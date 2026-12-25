use std::{
    collections::HashMap,
    fmt::Write,
    time::{Duration, Instant},
};

use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, HeaderName, HeaderValue, StatusCode},
};
use chrono::{DateTime, Utc};
use rustls_pki_types::ServerName;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::FromRow;
use tokio::{
    io::AsyncWriteExt,
    net::{TcpStream, UdpSocket},
};
use tokio_rustls::TlsConnector;
use uuid::Uuid;

use crate::{
    auth::{SiemManageUser, extract_client_ip},
    cluster::broadcast_sinks_invalidate,
    config::Config,
    error::{ApiError, ApiResult},
    models::AuditEventDto,
    netsec::{
        validate_outbound_host, validate_outbound_hostname_static, validate_outbound_url,
        validate_outbound_url_static,
    },
    routes::{
        audit::record_audit_event,
        credentials::{decrypt_secret_with_config, encrypt_secret},
    },
    state::AppState,
    tls::{build_reqwest_client, build_rustls_client_config, validate_optional_ca_pem},
};

const SINKS_CACHE_TTL: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LogSinkConfig {
    // Webhook fields
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub auth_header_name: String,
    #[serde(default)]
    pub hmac_header: String,
    #[serde(default)]
    pub custom_headers: HashMap<String, String>,
    #[serde(default)]
    pub timeout_secs: Option<u64>,
    // Syslog fields
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub port: Option<u16>,
    #[serde(default)]
    pub transport: String, // "udp" | "tcp"
    #[serde(default)]
    pub format: String, // "rfc5424" | "json" | "cef"
    #[serde(default)]
    pub hostname: String,
    #[serde(default)]
    pub app_name: String,
    // Optional PEM bundle for private/internal Root CA verification (Webhook HTTPS & Syslog TLS).
    #[serde(default)]
    pub ca_cert_pem: String,
}

#[derive(Debug, Clone)]
pub struct CachedLogSink {
    pub id: String,
    pub name: String,
    pub sink_type: String,
    pub config: LogSinkConfig,
    pub secret: String,
    pub event_filter: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogSinkDto {
    pub id: String,
    pub name: String,
    pub sink_type: String,
    pub enabled: bool,
    pub description: String,
    pub config: LogSinkConfig,
    pub has_secret: bool,
    pub event_filter: Vec<String>,
    pub last_delivery_at: Option<DateTime<Utc>>,
    pub last_delivery_status: Option<String>,
    pub last_delivery_error: String,
    pub delivered_count: i64,
    pub failed_count: i64,
    pub created_by: Option<String>,
    pub updated_by: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertLogSinkRequest {
    pub name: String,
    pub sink_type: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub config: LogSinkConfig,
    #[serde(default)]
    pub secret: Option<String>,
    #[serde(default)]
    pub clear_secret: bool,
    #[serde(default)]
    pub event_filter: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogSinkTestResponse {
    pub ok: bool,
    pub message: String,
}

fn default_true() -> bool {
    true
}

#[derive(FromRow)]
struct LogSinkRow {
    id: String,
    name: String,
    sink_type: String,
    enabled: bool,
    description: String,
    config: Value,
    secret_encrypted: String,
    event_filter: Vec<String>,
    last_delivery_at: Option<DateTime<Utc>>,
    last_delivery_status: Option<String>,
    last_delivery_error: String,
    delivered_count: i64,
    failed_count: i64,
    created_by: Option<String>,
    updated_by: Option<String>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

impl From<LogSinkRow> for LogSinkDto {
    fn from(r: LogSinkRow) -> Self {
        let config: LogSinkConfig = serde_json::from_value(r.config).unwrap_or_default();
        Self {
            id: r.id,
            name: r.name,
            sink_type: r.sink_type,
            enabled: r.enabled,
            description: r.description,
            config,
            has_secret: !r.secret_encrypted.is_empty(),
            event_filter: r.event_filter,
            last_delivery_at: r.last_delivery_at,
            last_delivery_status: r.last_delivery_status,
            last_delivery_error: r.last_delivery_error,
            delivered_count: r.delivered_count,
            failed_count: r.failed_count,
            created_by: r.created_by,
            updated_by: r.updated_by,
            created_at: r.created_at,
            updated_at: r.updated_at,
        }
    }
}

fn is_forbidden_custom_header(name: &str) -> bool {
    matches!(
        name.trim().to_ascii_lowercase().as_str(),
        "host"
            | "content-length"
            | "transfer-encoding"
            | "connection"
            | "keep-alive"
            | "proxy-authenticate"
            | "proxy-authorization"
            | "te"
            | "trailers"
            | "upgrade"
    )
}

fn normalize_event_filter(input: &[String]) -> Result<Vec<String>, ApiError> {
    let mut out = Vec::new();
    for raw in input {
        let f = raw.trim().to_ascii_uppercase();
        if f.is_empty() {
            continue;
        }
        if f.len() > 64 {
            return Err(ApiError::BadRequest(format!(
                "Event filter pattern '{f}' exceeds 64 characters."
            )));
        }
        if !out.contains(&f) {
            out.push(f);
        }
    }
    if out.len() > 50 {
        return Err(ApiError::BadRequest(
            "A maximum of 50 event filter patterns are permitted.".into(),
        ));
    }
    Ok(out)
}

fn validate_sink_request(req: &UpsertLogSinkRequest, allow_unsafe_urls: bool) -> ApiResult<()> {
    let name = req.name.trim();
    if name.is_empty() || name.len() > 120 {
        return Err(ApiError::BadRequest(
            "Sink name must be between 1 and 120 characters.".into(),
        ));
    }
    if req.description.len() > 500 {
        return Err(ApiError::BadRequest(
            "Sink description must be 500 characters or fewer.".into(),
        ));
    }
    match req.sink_type.as_str() {
        "webhook" => {
            validate_outbound_url_static(&req.config.url, allow_unsafe_urls)
                .map_err(ApiError::BadRequest)?;
            if let Some(t) = req.config.timeout_secs
                && !(1..=30).contains(&t) {
                    return Err(ApiError::BadRequest(
                        "Webhook timeoutSecs must be between 1 and 30.".into(),
                    ));
                }
            let auth_hdr = req.config.auth_header_name.trim();
            if !auth_hdr.is_empty()
                && (is_forbidden_custom_header(auth_hdr)
                    || HeaderName::from_bytes(auth_hdr.as_bytes()).is_err())
                {
                    return Err(ApiError::BadRequest(format!(
                        "Invalid or forbidden auth header name '{auth_hdr}'."
                    )));
                }
            let hmac_hdr = req.config.hmac_header.trim();
            if !hmac_hdr.is_empty()
                && (is_forbidden_custom_header(hmac_hdr)
                    || HeaderName::from_bytes(hmac_hdr.as_bytes()).is_err())
                {
                    return Err(ApiError::BadRequest(format!(
                        "Invalid or forbidden HMAC header name '{hmac_hdr}'."
                    )));
                }
            if req.config.custom_headers.len() > 20 {
                return Err(ApiError::BadRequest(
                    "A maximum of 20 custom headers are allowed.".into(),
                ));
            }
            for (k, v) in &req.config.custom_headers {
                if is_forbidden_custom_header(k)
                    || HeaderName::from_bytes(k.trim().as_bytes()).is_err()
                    || HeaderValue::from_str(v).is_err()
                {
                    return Err(ApiError::BadRequest(format!(
                        "Invalid or forbidden custom header '{k}'."
                    )));
                }
            }
        }
        "syslog" => {
            validate_outbound_hostname_static(&req.config.host, allow_unsafe_urls)
                .map_err(ApiError::BadRequest)?;
            if let Some(port) = req.config.port
                && port == 0 {
                    return Err(ApiError::BadRequest(
                        "Syslog port must be between 1 and 65535.".into(),
                    ));
                }
            let transport = req.config.transport.trim().to_ascii_lowercase();
            if !transport.is_empty() && !matches!(transport.as_str(), "udp" | "tcp" | "tls") {
                return Err(ApiError::BadRequest(
                    "Syslog transport must be 'udp', 'tcp', or 'tls'.".into(),
                ));
            }
            let format = req.config.format.trim().to_ascii_lowercase();
            if !format.is_empty() && !matches!(format.as_str(), "rfc5424" | "json" | "cef") {
                return Err(ApiError::BadRequest(
                    "Syslog format must be 'rfc5424', 'json', or 'cef'.".into(),
                ));
            }
        }
        _ => {
            return Err(ApiError::BadRequest(
                "sinkType must be 'webhook' or 'syslog'.".into(),
            ));
        }
    }
    validate_optional_ca_pem(&req.config.ca_cert_pem).map_err(ApiError::BadRequest)?;
    let _ = normalize_event_filter(&req.event_filter)?;
    Ok(())
}

/// RFC 2104 HMAC-SHA256 returning lowercase hex string.
pub fn compute_hmac_sha256_hex(secret: &[u8], data: &[u8]) -> String {
    const BLOCK_SIZE: usize = 64;
    let mut key_block = [0u8; BLOCK_SIZE];
    if secret.len() > BLOCK_SIZE {
        let digest = Sha256::digest(secret);
        key_block[..digest.len()].copy_from_slice(&digest);
    } else {
        key_block[..secret.len()].copy_from_slice(secret);
    }

    let mut ipad = [0x36u8; BLOCK_SIZE];
    let mut opad = [0x5cu8; BLOCK_SIZE];
    for i in 0..BLOCK_SIZE {
        ipad[i] ^= key_block[i];
        opad[i] ^= key_block[i];
    }

    let mut inner = Sha256::new();
    inner.update(ipad);
    inner.update(data);
    let inner_hash = inner.finalize();

    let mut outer = Sha256::new();
    outer.update(opad);
    outer.update(inner_hash);
    let mac = outer.finalize();

    let mut hex = String::with_capacity(mac.len() * 2);
    for b in mac {
        let _ = write!(&mut hex, "{b:02x}");
    }
    hex
}

pub fn matches_event_filter(filter: &[String], event_type: &str) -> bool {
    if filter.is_empty() {
        return true;
    }
    let ev = event_type.trim().to_ascii_uppercase();
    filter.iter().any(|raw| {
        let pat = raw.trim().to_ascii_uppercase();
        if pat.is_empty() || pat == "*" {
            return true;
        }
        if let Some(prefix) = pat.strip_suffix('*') {
            ev.starts_with(prefix)
        } else {
            ev == pat
        }
    })
}

fn sanitize_cef_value(s: &str) -> String {
    s.replace('\\', "\\\\")
        .replace('=', "\\=")
        .replace(['\r', '\n'], " ")
}

fn sanitize_cef_header(s: &str) -> String {
    s.replace('\\', "\\\\")
        .replace('|', "\\|")
        .replace(['\r', '\n'], " ")
}

pub fn format_syslog_message(cfg: &LogSinkConfig, dto: &AuditEventDto) -> String {
    let format = cfg.format.trim().to_ascii_lowercase();
    match format.as_str() {
        "json" => serde_json::to_string(dto)
            .unwrap_or_else(|_| "{}".to_string())
            .replace(['\r', '\n'], " "),
        "cef" => {
            format!(
                "CEF:0|GuacamoleBastion|BastionGateway|1.0|{}|{}|5|seq={} src={} suser={} cs1Label=target cs1={} cs2Label=hash cs2={} msg={}",
                sanitize_cef_header(&dto.event_type),
                sanitize_cef_header(&dto.event_type),
                dto.seq,
                sanitize_cef_value(&dto.actor_ip),
                sanitize_cef_value(&dto.actor),
                sanitize_cef_value(&dto.target_name),
                sanitize_cef_value(&dto.event_hash),
                sanitize_cef_value(&dto.reason),
            )
        }
        _ => {
            let ts = DateTime::<Utc>::from_timestamp_millis(dto.created_at)
                .unwrap_or_else(Utc::now)
                .to_rfc3339();
            let hostname = if cfg.hostname.trim().is_empty() {
                "guacamole-bastion"
            } else {
                cfg.hostname.trim()
            };
            let app_name = if cfg.app_name.trim().is_empty() {
                "custom-api"
            } else {
                cfg.app_name.trim()
            };
            let sanitize_sd = |s: &str| s.replace(['"', '\\', ']'], "_");
            format!(
                "<134>1 {} {} {} - {} [bastion@0 seq=\"{}\" actor=\"{}\" ip=\"{}\" target=\"{}\" hash=\"{}\"] {}",
                ts,
                hostname.replace(char::is_whitespace, "_"),
                app_name.replace(char::is_whitespace, "_"),
                sanitize_sd(&dto.event_type),
                dto.seq,
                sanitize_sd(&dto.actor),
                sanitize_sd(&dto.actor_ip),
                sanitize_sd(&dto.target_name),
                dto.event_hash,
                dto.reason.replace(['\r', '\n'], " "),
            )
        }
    }
}

pub async fn deliver_to_sink(
    http: &reqwest::Client,
    cfg: &Config,
    sink: &CachedLogSink,
    dto: &AuditEventDto,
) -> Result<(), String> {
    let allow_unsafe_urls = cfg.allow_unsafe_outbound_urls;
    match sink.sink_type.as_str() {
        "webhook" => {
            let validated_url =
                validate_outbound_url(sink.config.url.trim(), allow_unsafe_urls).await?;
            let body = serde_json::to_vec(dto).map_err(|e| format!("Failed to serialize event: {e}"))?;
            let timeout = Duration::from_secs(sink.config.timeout_secs.unwrap_or(5).clamp(1, 30));
            let custom_http;
            let client = if sink.config.ca_cert_pem.trim().is_empty() {
                http
            } else {
                custom_http = build_reqwest_client(cfg, Some(&sink.config.ca_cert_pem), timeout)?;
                &custom_http
            };
            let mut req = client
                .post(validated_url)
                .timeout(timeout)
                .header("content-type", "application/json")
                .header("X-Bastion-Event", &dto.event_type)
                .header("X-Bastion-Hash", &dto.event_hash);

            for (k, v) in &sink.config.custom_headers {
                if !is_forbidden_custom_header(k)
                    && let (Ok(hk), Ok(hv)) = (
                        HeaderName::from_bytes(k.trim().as_bytes()),
                        HeaderValue::from_str(v),
                    ) {
                        req = req.header(hk, hv);
                    }
            }

            if !sink.secret.is_empty() {
                let auth_hdr = sink.config.auth_header_name.trim();
                if !auth_hdr.is_empty()
                    && let Ok(hk) = HeaderName::from_bytes(auth_hdr.as_bytes()) {
                        let val = if auth_hdr.eq_ignore_ascii_case("authorization")
                            && !sink.secret.to_ascii_lowercase().starts_with("bearer ")
                            && !sink.secret.to_ascii_lowercase().starts_with("basic ")
                        {
                            format!("Bearer {}", sink.secret)
                        } else {
                            sink.secret.clone()
                        };
                        if let Ok(hv) = HeaderValue::from_str(&val) {
                            req = req.header(hk, hv);
                        }
                    }
                let hmac_hdr = if !sink.config.hmac_header.trim().is_empty() {
                    sink.config.hmac_header.trim()
                } else if auth_hdr.is_empty() {
                    "X-Bastion-Signature"
                } else {
                    ""
                };
                if !hmac_hdr.is_empty() {
                    let sig = compute_hmac_sha256_hex(sink.secret.as_bytes(), &body);
                    if let (Ok(hk), Ok(hv)) = (
                        HeaderName::from_bytes(hmac_hdr.as_bytes()),
                        HeaderValue::from_str(&format!("sha256={sig}")),
                    ) {
                        req = req.header(hk, hv);
                    }
                }
            }

            let resp = req
                .body(body)
                .send()
                .await
                .map_err(|e| format!("Webhook request failed: {e}"))?;
            if !resp.status().is_success() {
                return Err(format!("Webhook returned HTTP {}", resp.status()));
            }
            Ok(())
        }
        "syslog" => {
            let host = sink.config.host.trim();
            let transport = sink.config.transport.trim().to_ascii_lowercase();
            let default_port = if transport == "tls" { 6514 } else { 514 };
            let port = sink.config.port.unwrap_or(default_port);
            let msg = format_syslog_message(&sink.config, dto);
            let target = validate_outbound_host(host, port, allow_unsafe_urls).await?;

            if transport == "tls" {
                let tls_cfg = build_rustls_client_config(cfg, Some(&sink.config.ca_cert_pem))?;
                let connector = TlsConnector::from(tls_cfg);
                let server_name = ServerName::try_from(host.to_string())
                    .map_err(|e| format!("Invalid TLS server name '{host}': {e}"))?;
                let tcp = tokio::time::timeout(
                    Duration::from_secs(5),
                    TcpStream::connect(target),
                )
                .await
                .map_err(|_| format!("Syslog TLS TCP connect timed out ({host}:{port})"))?
                .map_err(|e| format!("Syslog TLS TCP connect failed ({host}:{port}): {e}"))?;
                let mut tls_stream = tokio::time::timeout(
                    Duration::from_secs(5),
                    connector.connect(server_name, tcp),
                )
                .await
                .map_err(|_| format!("Syslog TLS handshake timed out ({host}:{port})"))?
                .map_err(|e| format!("Syslog TLS handshake failed ({host}:{port}): {e}"))?;
                let mut payload = msg.into_bytes();
                payload.push(b'\n');
                tokio::time::timeout(Duration::from_secs(5), async {
                    tls_stream.write_all(&payload).await?;
                    tls_stream.flush().await?;
                    tls_stream.shutdown().await
                })
                .await
                .map_err(|_| format!("Syslog TLS write timed out ({host}:{port})"))?
                .map_err(|e| format!("Syslog TLS write failed ({host}:{port}): {e}"))?;
            } else if transport == "tcp" {
                let mut stream = tokio::time::timeout(
                    Duration::from_secs(5),
                    TcpStream::connect(target),
                )
                .await
                .map_err(|_| format!("Syslog TCP connect timed out ({host}:{port})"))?
                .map_err(|e| format!("Syslog TCP connect failed ({host}:{port}): {e}"))?;
                let mut payload = msg.into_bytes();
                payload.push(b'\n');
                tokio::time::timeout(Duration::from_secs(5), async {
                    stream.write_all(&payload).await?;
                    stream.flush().await
                })
                .await
                .map_err(|_| format!("Syslog TCP write timed out ({host}:{port})"))?
                .map_err(|e| format!("Syslog TCP write failed ({host}:{port}): {e}"))?;
            } else {
                let bind_addr = if target.is_ipv6() { "[::]:0" } else { "0.0.0.0:0" };
                let sock = UdpSocket::bind(bind_addr)
                    .await
                    .map_err(|e| format!("Failed to bind UDP socket: {e}"))?;
                sock.send_to(msg.as_bytes(), target)
                    .await
                    .map_err(|e| format!("Syslog UDP send failed ({host}:{port}): {e}"))?;
            }
            Ok(())
        }
        other => Err(format!("Unsupported sink type '{other}'")),
    }
}

async fn load_enabled_sinks(state: &AppState) -> Vec<CachedLogSink> {
    let now = Instant::now();
    {
        let guard = state.sinks_cache.read().await;
        if let Some((items, expires_at)) = &*guard
            && *expires_at > now {
                return items.clone();
            }
    }

    let rows: Result<Vec<LogSinkRow>, sqlx::Error> = sqlx::query_as(
        r#"
        SELECT id, name, sink_type, enabled, description, config, secret_encrypted,
               event_filter, last_delivery_at, last_delivery_status, last_delivery_error,
               delivered_count, failed_count, created_by, updated_by, created_at, updated_at
        FROM guac_ui_log_sinks
        WHERE enabled = TRUE
        ORDER BY created_at ASC
        "#,
    )
    .fetch_all(&state.db)
    .await;

    let sinks: Vec<CachedLogSink> = match rows {
        Ok(list) => list
            .into_iter()
            .map(|r| {
                let config: LogSinkConfig = serde_json::from_value(r.config).unwrap_or_default();
                let secret = decrypt_secret_with_config(&state.config, &r.secret_encrypted)
                    .unwrap_or_default();
                CachedLogSink {
                    id: r.id,
                    name: r.name,
                    sink_type: r.sink_type,
                    config,
                    secret,
                    event_filter: r.event_filter,
                }
            })
            .collect(),
        Err(err) => {
            tracing::warn!(error = %err, "Failed to load enabled log sinks");
            return Vec::new();
        }
    };

    let mut guard = state.sinks_cache.write().await;
    *guard = Some((sinks.clone(), now + SINKS_CACHE_TTL));
    sinks
}

async fn update_delivery_stats(state: &AppState, sink_id: &str, result: &Result<(), String>) {
    let (status, err_text, delivered_inc, failed_inc): (&str, String, i64, i64) = match result {
        Ok(()) => ("ok", String::new(), 1, 0),
        Err(msg) => ("error", msg.chars().take(400).collect(), 0, 1),
    };
    let _ = sqlx::query(
        r#"
        UPDATE guac_ui_log_sinks
        SET last_delivery_at = NOW(),
            last_delivery_status = $2,
            last_delivery_error = $3,
            delivered_count = delivered_count + $4,
            failed_count = failed_count + $5
        WHERE id = $1
        "#,
    )
    .bind(sink_id)
    .bind(status)
    .bind(&err_text)
    .bind(delivered_inc)
    .bind(failed_inc)
    .execute(&state.db)
    .await;
}

pub fn dispatch_to_configured_sinks(state: AppState, dto: AuditEventDto) {
    tokio::spawn(async move {
        let Ok(_permit) = state.sink_semaphore.clone().acquire_owned().await else {
            return;
        };
        let sinks = load_enabled_sinks(&state).await;
        for sink in sinks {
            if !matches_event_filter(&sink.event_filter, &dto.event_type) {
                continue;
            }
            let backoffs = [Duration::from_secs(1), Duration::from_secs(3)];
            let mut last_res = deliver_to_sink(&state.http, &state.config, &sink, &dto).await;
            if last_res.is_err() {
                for delay in backoffs {
                    tokio::time::sleep(delay).await;
                    last_res = deliver_to_sink(&state.http, &state.config, &sink, &dto).await;
                    if last_res.is_ok() {
                        break;
                    }
                }
            }
            if let Err(ref err) = last_res {
                state.metrics.inc_siem_failed();
                tracing::warn!(
                    sink_id = %sink.id,
                    sink_name = %sink.name,
                    error = %err,
                    "Failed to deliver audit event to log sink after retries"
                );
            } else {
                state.metrics.inc_siem_ok();
            }
            update_delivery_stats(&state, &sink.id, &last_res).await;
        }
    });
}

/// GET /custom-api/log-sinks (admin only)
pub async fn list_log_sinks(
    State(state): State<AppState>,
    SiemManageUser(_user): SiemManageUser,
) -> ApiResult<Json<Vec<LogSinkDto>>> {
    let rows: Vec<LogSinkRow> = sqlx::query_as(
        r#"
        SELECT id, name, sink_type, enabled, description, config, secret_encrypted,
               event_filter, last_delivery_at, last_delivery_status, last_delivery_error,
               delivered_count, failed_count, created_by, updated_by, created_at, updated_at
        FROM guac_ui_log_sinks
        ORDER BY updated_at DESC, name ASC
        "#,
    )
    .fetch_all(&state.db)
    .await?;

    Ok(Json(rows.into_iter().map(Into::into).collect()))
}

/// POST /custom-api/log-sinks (admin only)
pub async fn create_log_sink(
    State(state): State<AppState>,
    headers: HeaderMap,
    SiemManageUser(user): SiemManageUser,
    Json(payload): Json<UpsertLogSinkRequest>,
) -> ApiResult<(StatusCode, Json<LogSinkDto>)> {
    validate_sink_request(&payload, state.config.allow_unsafe_outbound_urls)?;
    let event_filter = normalize_event_filter(&payload.event_filter)?;

    let id = format!("sink-{}", Uuid::new_v4().simple());
    let secret_plain = payload.secret.unwrap_or_default();
    let secret_encrypted = encrypt_secret(&state.config.vault_key, secret_plain.trim())?;
    let config_json = serde_json::to_value(&payload.config)
        .map_err(|e| ApiError::BadRequest(format!("Invalid log sink config: {e}")))?;

    let row: LogSinkRow = sqlx::query_as(
        r#"
        INSERT INTO guac_ui_log_sinks (
            id, name, sink_type, enabled, description, config, secret_encrypted,
            event_filter, created_by, updated_by, created_at, updated_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9, NOW(), NOW())
        RETURNING id, name, sink_type, enabled, description, config, secret_encrypted,
                  event_filter, last_delivery_at, last_delivery_status, last_delivery_error,
                  delivered_count, failed_count, created_by, updated_by, created_at, updated_at
        "#,
    )
    .bind(&id)
    .bind(payload.name.trim())
    .bind(payload.sink_type.trim())
    .bind(payload.enabled)
    .bind(payload.description.trim())
    .bind(&config_json)
    .bind(&secret_encrypted)
    .bind(&event_filter)
    .bind(&user.username)
    .fetch_one(&state.db)
    .await?;

    state.invalidate_sinks_cache().await;
    broadcast_sinks_invalidate(&state).await;

    record_audit_event(
        &state,
        "LOG_SINK_CREATED",
        &user.username,
        &extract_client_ip(&headers),
        "log_sink",
        &row.name,
        "Created SIEM log forwarding sink",
        json!({ "id": row.id, "sinkType": row.sink_type, "enabled": row.enabled }),
    )
    .await;

    Ok((StatusCode::CREATED, Json(row.into())))
}

/// PUT /custom-api/log-sinks/{id} (admin only)
pub async fn update_log_sink(
    State(state): State<AppState>,
    headers: HeaderMap,
    SiemManageUser(user): SiemManageUser,
    Path(id): Path<String>,
    Json(payload): Json<UpsertLogSinkRequest>,
) -> ApiResult<Json<LogSinkDto>> {
    validate_sink_request(&payload, state.config.allow_unsafe_outbound_urls)?;
    let event_filter = normalize_event_filter(&payload.event_filter)?;

    let existing: Option<LogSinkRow> = sqlx::query_as(
        r#"
        SELECT id, name, sink_type, enabled, description, config, secret_encrypted,
               event_filter, last_delivery_at, last_delivery_status, last_delivery_error,
               delivered_count, failed_count, created_by, updated_by, created_at, updated_at
        FROM guac_ui_log_sinks
        WHERE id = $1
        "#,
    )
    .bind(&id)
    .fetch_optional(&state.db)
    .await?;

    let existing =
        existing.ok_or_else(|| ApiError::NotFound(format!("Log sink '{id}' not found.")))?;

    let secret_encrypted = if payload.clear_secret {
        String::new()
    } else if let Some(raw) = payload.secret.as_deref() {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            existing.secret_encrypted
        } else {
            encrypt_secret(&state.config.vault_key, trimmed)?
        }
    } else {
        existing.secret_encrypted
    };

    let config_json = serde_json::to_value(&payload.config)
        .map_err(|e| ApiError::BadRequest(format!("Invalid log sink config: {e}")))?;

    let row: LogSinkRow = sqlx::query_as(
        r#"
        UPDATE guac_ui_log_sinks
        SET name = $2,
            sink_type = $3,
            enabled = $4,
            description = $5,
            config = $6,
            secret_encrypted = $7,
            event_filter = $8,
            updated_by = $9,
            updated_at = NOW()
        WHERE id = $1
        RETURNING id, name, sink_type, enabled, description, config, secret_encrypted,
                  event_filter, last_delivery_at, last_delivery_status, last_delivery_error,
                  delivered_count, failed_count, created_by, updated_by, created_at, updated_at
        "#,
    )
    .bind(&id)
    .bind(payload.name.trim())
    .bind(payload.sink_type.trim())
    .bind(payload.enabled)
    .bind(payload.description.trim())
    .bind(&config_json)
    .bind(&secret_encrypted)
    .bind(&event_filter)
    .bind(&user.username)
    .fetch_one(&state.db)
    .await?;

    state.invalidate_sinks_cache().await;
    broadcast_sinks_invalidate(&state).await;

    record_audit_event(
        &state,
        "LOG_SINK_UPDATED",
        &user.username,
        &extract_client_ip(&headers),
        "log_sink",
        &row.name,
        "Updated SIEM log forwarding sink",
        json!({ "id": row.id, "sinkType": row.sink_type, "enabled": row.enabled }),
    )
    .await;

    Ok(Json(row.into()))
}

/// DELETE /custom-api/log-sinks/{id} (admin only)
pub async fn delete_log_sink(
    State(state): State<AppState>,
    headers: HeaderMap,
    SiemManageUser(user): SiemManageUser,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    let deleted: Option<(String, String)> = sqlx::query_as(
        "DELETE FROM guac_ui_log_sinks WHERE id = $1 RETURNING name, sink_type",
    )
    .bind(&id)
    .fetch_optional(&state.db)
    .await?;

    let (name, sink_type) =
        deleted.ok_or_else(|| ApiError::NotFound(format!("Log sink '{id}' not found.")))?;

    state.invalidate_sinks_cache().await;
    broadcast_sinks_invalidate(&state).await;

    record_audit_event(
        &state,
        "LOG_SINK_DELETED",
        &user.username,
        &extract_client_ip(&headers),
        "log_sink",
        &name,
        "Deleted SIEM log forwarding sink",
        json!({ "id": id, "sinkType": sink_type }),
    )
    .await;

    Ok(StatusCode::NO_CONTENT)
}

/// POST /custom-api/log-sinks/{id}/test (admin only)
pub async fn test_log_sink(
    State(state): State<AppState>,
    headers: HeaderMap,
    SiemManageUser(user): SiemManageUser,
    Path(id): Path<String>,
) -> ApiResult<Json<LogSinkTestResponse>> {
    let row: LogSinkRow = sqlx::query_as(
        r#"
        SELECT id, name, sink_type, enabled, description, config, secret_encrypted,
               event_filter, last_delivery_at, last_delivery_status, last_delivery_error,
               delivered_count, failed_count, created_by, updated_by, created_at, updated_at
        FROM guac_ui_log_sinks
        WHERE id = $1
        "#,
    )
    .bind(&id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| ApiError::NotFound(format!("Log sink '{id}' not found.")))?;

    let config: LogSinkConfig = serde_json::from_value(row.config.clone()).unwrap_or_default();
    let secret = decrypt_secret_with_config(&state.config, &row.secret_encrypted)?;
    let sink = CachedLogSink {
        id: row.id.clone(),
        name: row.name.clone(),
        sink_type: row.sink_type.clone(),
        config,
        secret,
        event_filter: row.event_filter.clone(),
    };

    let sample = AuditEventDto {
        seq: 0,
        id: format!("test-{}", Uuid::new_v4()),
        event_type: "LOG_SINK_TEST".into(),
        actor: user.username.clone(),
        actor_ip: extract_client_ip(&headers),
        target_type: "log_sink".into(),
        target_name: row.name.clone(),
        reason: "Connectivity verification test event from Guacamole Bastion Admin UI".into(),
        detail: json!({ "sinkId": row.id, "sinkType": row.sink_type, "test": true }),
        created_at: Utc::now().timestamp_millis(),
        prev_hash: "TEST".into(),
        event_hash: "0000000000000000000000000000000000000000000000000000000000000000".into(),
    };

    let res = deliver_to_sink(&state.http, &state.config, &sink, &sample).await;
    update_delivery_stats(&state, &sink.id, &res).await;

    match res {
        Ok(()) => Ok(Json(LogSinkTestResponse {
            ok: true,
            message: format!("Test event delivered successfully to '{}'.", row.name),
        })),
        Err(msg) => Ok(Json(LogSinkTestResponse {
            ok: false,
            message: msg,
        })),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_event() -> AuditEventDto {
        AuditEventDto {
            seq: 42,
            id: "aud-test-42".into(),
            event_type: "AUTH_LOGIN_SUCCESS".into(),
            actor: "alice".into(),
            actor_ip: "10.0.0.7".into(),
            target_type: "auth".into(),
            target_name: "prod=bastion|01".into(),
            reason: "line1\nline2".into(),
            detail: json!({"method": "oidc"}),
            created_at: 1_797_434_889_000,
            prev_hash: "prev".into(),
            event_hash: "deadbeef".into(),
        }
    }

    #[test]
    fn computes_rfc4231_hmac_sha256_vector() {
        // RFC 4231 Test Case 2 ("Jefe" / "what do ya want for nothing?")
        let mac = compute_hmac_sha256_hex(b"Jefe", b"what do ya want for nothing?");
        assert_eq!(
            mac,
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
        );
    }

    #[test]
    fn matches_exact_and_prefix_event_filters() {
        assert!(matches_event_filter(&[], "ANYTHING"));
        assert!(matches_event_filter(&["auth_*".into()], "AUTH_LOGIN_SUCCESS"));
        assert!(!matches_event_filter(&["auth_*".into()], "POLICY_UPDATED"));
        assert!(matches_event_filter(&["policy_updated".into()], "POLICY_UPDATED"));
    }

    #[test]
    fn formats_syslog_rfc5424_json_and_cef() {
        let dto = sample_event();

        let rfc = format_syslog_message(
            &LogSinkConfig {
                format: "rfc5424".into(),
                hostname: "gw-1".into(),
                app_name: "bastion".into(),
                ..Default::default()
            },
            &dto,
        );
        assert!(rfc.starts_with("<134>1 "));
        assert!(rfc.contains("gw-1 bastion - AUTH_LOGIN_SUCCESS"));
        assert!(!rfc.contains('\n'));

        let cef = format_syslog_message(
            &LogSinkConfig {
                format: "cef".into(),
                ..Default::default()
            },
            &dto,
        );
        assert!(cef.starts_with("CEF:0|GuacamoleBastion|BastionGateway|1.0|AUTH_LOGIN_SUCCESS|"));
        assert!(cef.contains("cs1=prod\\=bastion|01"));
        assert!(!cef.contains('\n'));

        let json_msg = format_syslog_message(
            &LogSinkConfig {
                format: "json".into(),
                ..Default::default()
            },
            &dto,
        );
        let parsed: Value = serde_json::from_str(&json_msg).expect("valid JSON");
        assert_eq!(parsed["eventType"], "AUTH_LOGIN_SUCCESS");
        assert_eq!(parsed["actor"], "alice");
    }

    #[test]
    fn validates_syslog_tls_and_blocks_ssrf_targets() {
        let tls_sink = UpsertLogSinkRequest {
            name: "siem-tls".into(),
            sink_type: "syslog".into(),
            enabled: true,
            description: String::new(),
            config: LogSinkConfig {
                host: "siem.corp.local".into(),
                port: Some(6514),
                transport: "tls".into(),
                format: "rfc5424".into(),
                ..Default::default()
            },
            secret: None,
            clear_secret: false,
            event_filter: vec![],
        };
        assert!(validate_sink_request(&tls_sink, false).is_ok());

        let ssrf_hook = UpsertLogSinkRequest {
            name: "bad-hook".into(),
            sink_type: "webhook".into(),
            enabled: true,
            description: String::new(),
            config: LogSinkConfig {
                url: "http://169.254.169.254/latest/meta-data/".into(),
                ..Default::default()
            },
            secret: None,
            clear_secret: false,
            event_filter: vec![],
        };
        assert!(validate_sink_request(&ssrf_hook, false).is_err());
        assert!(validate_sink_request(&ssrf_hook, true).is_ok());
    }
}
