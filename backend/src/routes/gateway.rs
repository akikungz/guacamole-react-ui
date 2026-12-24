use std::{
    collections::HashMap,
    sync::Arc,
    time::Duration,
};

use axum::{
    Json,
    body::Body,
    extract::{Request, State},
    http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode},
    response::{IntoResponse, Response},
};
use bytes::Bytes;
use futures_util::TryStreamExt;
use http_body_util::BodyExt;
use serde_json::{Value, json};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
};
use url::Url;
use uuid::Uuid;

use crate::{
    auth::{
        AuthUser, AuthenticatedUser, evict_cached_token, extract_client_ip,
        extract_token_header, hash_token, is_user_disabled_in_db,
        is_user_disabled_or_deleted_in_db, verify_token_str,
    },
    cluster::terminate_all_user_sessions,
    error::{ApiError, ApiResult},
    routes::{
        audit::{find_disallowed_protocol, record_audit_event},
        compliance::index_history_recordings_from_json,
        credentials::{
            CREDENTIAL_SENTINEL_PARAM, ResolvedSharedCredential,
            apply_shared_credential_to_params, is_connection_bound_to_credential,
            remove_connection_credential_binding, resolve_shared_credential_for_user,
            upsert_connection_credential_binding,
        },
        sso,
    },
    state::{ActiveTunnelTracker, AppState, SecurityPolicySnapshot},
};

const MAX_JSON_BODY_BYTES: usize = 4 * 1024 * 1024;
const MAX_FORM_BODY_BYTES: usize = 64 * 1024;
const MAX_WS_FRAME_SAMPLE_BYTES: usize = 512;

#[derive(Debug)]
struct TunnelReject {
    status: StatusCode,
    guac_code: i32,
    message: &'static str,
}

impl IntoResponse for TunnelReject {
    fn into_response(self) -> Response {
        let mut res = (self.status, self.message).into_response();
        let h = res.headers_mut();
        if let Ok(v) = HeaderValue::from_str(&self.guac_code.to_string()) {
            h.insert(HeaderName::from_static("guacamole-status-code"), v);
        }
        if let Ok(v) = HeaderValue::from_str(self.message) {
            h.insert(HeaderName::from_static("guacamole-error-message"), v);
        }
        res
    }
}

/// POST /custom-api/sessions/keepalive
/// Resets server-side idle timers for active tunnels owned by the caller.
pub async fn keepalive_session(
    State(state): State<AppState>,
    headers: HeaderMap,
    AuthUser(user): AuthUser,
) -> ApiResult<Json<Value>> {
    let token = extract_token_header(&headers)?;
    let token_hash = hash_token(token);
    let refreshed = crate::cluster::touch_cluster_tunnels(&state, &token_hash, &user.username).await;
    Ok(Json(json!({
        "ok": true,
        "refreshedTunnels": refreshed,
    })))
}

async fn authorize_tunnel_connect(
    state: &AppState,
    token: &str,
    data_source: &str,
    target_type: &str,
    target_id: &str,
    explicit_grant_id: Option<&str>,
    actor_ip: &str,
) -> Result<(AuthenticatedUser, SecurityPolicySnapshot), TunnelReject> {
    if token.trim().is_empty() {
        return Err(TunnelReject {
            status: StatusCode::UNAUTHORIZED,
            guac_code: 769,
            message: "Missing Guacamole authentication token",
        });
    }
    if data_source.trim().is_empty()
        || target_id.trim().is_empty()
        || !matches!(target_type, "c" | "g" | "a")
    {
        return Err(TunnelReject {
            status: StatusCode::BAD_REQUEST,
            guac_code: 512,
            message: "Missing Guacamole tunnel target parameters",
        });
    }

    let user = verify_token_str(state, token, actor_ip)
        .await
        .map_err(|_| TunnelReject {
        status: StatusCode::UNAUTHORIZED,
        guac_code: 769,
        message: "Invalid or expired Guacamole authentication token",
    })?;

    let policy = state.get_security_policy().await.map_err(|err| {
        tracing::error!(error = %err, "Failed to verify security policy before tunnel handshake");
        TunnelReject {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            guac_code: 512,
            message: "Unable to verify organization security policy",
        }
    })?;

    if data_source == state.config.connection_data_source {
        let mut target_protocols: Vec<String> = Vec::new();
        if target_type == "c" {
            if let Ok(conn_id) = target_id.trim().parse::<i32>() {
                if let Ok(Some(db_proto)) = sqlx::query_scalar::<_, String>(
                    "SELECT LOWER(protocol) FROM guacamole_connection WHERE connection_id = $1",
                )
                .bind(conn_id)
                .fetch_optional(&state.db)
                .await
                {
                    target_protocols.push(db_proto);
                }
            }
        } else if target_type == "g" {
            if let Ok(group_id) = target_id.trim().parse::<i32>() {
                if let Ok(db_protos) = sqlx::query_scalar::<_, String>(
                    "SELECT DISTINCT LOWER(protocol) FROM guacamole_connection WHERE parent_id = $1",
                )
                .bind(group_id)
                .fetch_all(&state.db)
                .await
                {
                    target_protocols.extend(db_protos);
                }
            }
        }
        if let Some(disallowed) =
            find_disallowed_protocol(&target_protocols, &policy.allowed_protocols)
        {
            record_audit_event(
                state,
                "SESSION_ACCESS_DENIED",
                &user.username,
                actor_ip,
                "connection",
                &format!("{data_source}:{target_type}:{target_id}"),
                "Blocked tunnel handshake: protocol disabled by organization policy",
                json!({
                    "protocol": disallowed,
                    "dataSource": data_source,
                    "targetType": target_type,
                    "targetId": target_id,
                }),
            )
            .await;
            return Err(TunnelReject {
                status: StatusCode::FORBIDDEN,
                guac_code: 771,
                message: "Connection protocol is disabled by organization policy",
            });
        }
    }

    if policy.require_access_reason {
        let token_hash = hash_token(token);
        let consumed: Result<Option<String>, sqlx::Error> = sqlx::query_scalar(
            r#"
            UPDATE guac_ui_access_grants
            SET use_count = use_count + 1
            WHERE grant_id = (
                SELECT grant_id
                FROM guac_ui_access_grants
                WHERE token_hash = $1
                  AND data_source = $2
                  AND target_type = $3
                  AND target_id = $4
                  AND ($5::text IS NULL OR grant_id = $5)
                  AND expires_at > NOW()
                  AND use_count < max_uses
                ORDER BY created_at DESC
                LIMIT 1
                FOR UPDATE
            )
            RETURNING grant_id
            "#,
        )
        .bind(&token_hash)
        .bind(data_source)
        .bind(target_type)
        .bind(target_id)
        .bind(explicit_grant_id)
        .fetch_optional(&state.db)
        .await;

        match consumed {
            Ok(Some(_grant_id)) => {}
            Ok(None) => {
                record_audit_event(
                    state,
                    "SESSION_ACCESS_DENIED",
                    &user.username,
                    actor_ip,
                    "connection",
                    &format!("{data_source}:{target_type}:{target_id}"),
                    "Blocked tunnel handshake without valid access justification grant",
                    json!({
                        "dataSource": data_source,
                        "targetType": target_type,
                        "targetId": target_id,
                    }),
                )
                .await;
                return Err(TunnelReject {
                    status: StatusCode::FORBIDDEN,
                    guac_code: 771,
                    message: "Access justification required before connecting",
                });
            }
            Err(err) => {
                tracing::error!(error = %err, "Access grant verification failed");
                return Err(TunnelReject {
                    status: StatusCode::INTERNAL_SERVER_ERROR,
                    guac_code: 512,
                    message: "Unable to verify access justification grant",
                });
            }
        }
    }

    Ok((user, policy))
}

/// Inspect a Guacamole wire-format instruction stream (`<len>.<opcode>[,arg...];`)
/// and return true if it contains genuine user interaction rather than keepalive/sync frames.
pub fn has_user_activity_instruction(stream: &str) -> bool {
    let mut rest = stream;
    while !rest.is_empty() {
        let Some(dot_idx) = rest.find('.') else {
            break;
        };
        let len_str = &rest[..dot_idx];
        let Ok(elem_utf16_len) = len_str.parse::<usize>() else {
            break;
        };
        let after_dot = &rest[dot_idx + 1..];

        // Advance `elem_utf16_len` UTF-16 code units (matching Guacamole JS wire framing).
        let mut utf16_seen = 0usize;
        let mut end_byte: Option<usize> = None;
        if elem_utf16_len == 0 {
            end_byte = Some(0);
        } else {
            for (idx, ch) in after_dot.char_indices() {
                utf16_seen += ch.len_utf16();
                if utf16_seen >= elem_utf16_len {
                    end_byte = Some(idx + ch.len_utf8());
                    break;
                }
            }
        }
        let Some(val_end) = end_byte else {
            break;
        };

        let elem = &after_dot[..val_end];
        let after_elem = &after_dot[val_end..];
        let Some(delim) = after_elem.chars().next() else {
            // Incomplete instruction, but if this is the opcode itself we can still inspect it.
            if is_user_activity_opcode(elem) {
                return true;
            }
            break;
        };

        if delim != ',' && delim != ';' {
            break;
        }

        // The first element of an instruction is its opcode.
        if is_user_activity_opcode(elem) {
            return true;
        }

        // Skip remaining arguments of this instruction until `;`.
        rest = &after_elem[1..];
        if delim == ',' {
            let mut in_args = true;
            while in_args && !rest.is_empty() {
                let Some(d) = rest.find('.') else {
                    rest = "";
                    break;
                };
                let Ok(alen) = rest[..d].parse::<usize>() else {
                    rest = "";
                    break;
                };
                let after = &rest[d + 1..];
                let mut u = 0usize;
                let mut bend = if alen == 0 { Some(0) } else { None };
                if alen > 0 {
                    for (idx, ch) in after.char_indices() {
                        u += ch.len_utf16();
                        if u >= alen {
                            bend = Some(idx + ch.len_utf8());
                            break;
                        }
                    }
                }
                let Some(b) = bend else {
                    rest = "";
                    break;
                };
                let rem = &after[b..];
                match rem.chars().next() {
                    Some(',') => rest = &rem[1..],
                    Some(';') => {
                        rest = &rem[1..];
                        in_args = false;
                    }
                    _ => {
                        rest = "";
                        in_args = false;
                    }
                }
            }
        }
    }
    false
}

fn is_user_activity_opcode(opcode: &str) -> bool {
    matches!(
        opcode,
        "key" | "mouse" | "touch" | "clipboard" | "file" | "pipe" | "argv"
    )
}

#[derive(Debug)]
enum WsScanStage {
    Header {
        buf: [u8; 14],
        len: usize,
    },
    Payload {
        opcode: u8,
        masked: bool,
        mask_key: [u8; 4],
        remaining: u64,
        offset: usize,
        sample: Vec<u8>,
    },
}

/// Incremental RFC 6455 client->server frame inspector that detects genuine user input
/// without buffering entire frames or altering forwarded bytes.
#[derive(Debug)]
pub struct WsClientFrameScanner {
    stage: WsScanStage,
}

impl WsClientFrameScanner {
    pub fn new() -> Self {
        Self {
            stage: WsScanStage::Header {
                buf: [0u8; 14],
                len: 0,
            },
        }
    }

    pub fn observe(&mut self, mut input: &[u8]) -> bool {
        let mut activity = false;
        while !input.is_empty() {
            match &mut self.stage {
                WsScanStage::Header { buf, len } => {
                    while *len < 2 && !input.is_empty() {
                        buf[*len] = input[0];
                        *len += 1;
                        input = &input[1..];
                    }
                    if *len < 2 {
                        break;
                    }

                    let opcode = buf[0] & 0x0f;
                    let masked = (buf[1] & 0x80) != 0;
                    let len7 = buf[1] & 0x7f;
                    let ext = match len7 {
                        126 => 2,
                        127 => 8,
                        _ => 0,
                    };
                    let needed = 2 + ext + if masked { 4 } else { 0 };

                    while *len < needed && !input.is_empty() {
                        buf[*len] = input[0];
                        *len += 1;
                        input = &input[1..];
                    }
                    if *len < needed {
                        break;
                    }

                    let payload_len: u64 = match len7 {
                        126 => u16::from_be_bytes([buf[2], buf[3]]) as u64,
                        127 => u64::from_be_bytes([
                            buf[2], buf[3], buf[4], buf[5], buf[6], buf[7], buf[8], buf[9],
                        ]),
                        n => n as u64,
                    };
                    let mask_start = 2 + ext;
                    let mask_key = if masked {
                        [
                            buf[mask_start],
                            buf[mask_start + 1],
                            buf[mask_start + 2],
                            buf[mask_start + 3],
                        ]
                    } else {
                        [0; 4]
                    };

                    if payload_len == 0 {
                        *len = 0;
                    } else {
                        self.stage = WsScanStage::Payload {
                            opcode,
                            masked,
                            mask_key,
                            remaining: payload_len,
                            offset: 0,
                            sample: Vec::new(),
                        };
                    }
                }
                WsScanStage::Payload {
                    opcode,
                    masked,
                    mask_key,
                    remaining,
                    offset,
                    sample,
                } => {
                    let take = (*remaining).min(input.len() as u64) as usize;
                    if *opcode == 0x01 && sample.len() < MAX_WS_FRAME_SAMPLE_BYTES {
                        let copy_len = take.min(MAX_WS_FRAME_SAMPLE_BYTES - sample.len());
                        for (i, &byte) in input[..copy_len].iter().enumerate() {
                            let plain = if *masked {
                                byte ^ mask_key[(*offset + i) % 4]
                            } else {
                                byte
                            };
                            sample.push(plain);
                        }
                    }

                    *offset = offset.saturating_add(take);
                    *remaining -= take as u64;
                    input = &input[take..];

                    if *remaining == 0 {
                        if *opcode == 0x01 && !sample.is_empty() {
                            let text = String::from_utf8_lossy(sample);
                            if has_user_activity_instruction(&text) {
                                activity = true;
                            }
                        }
                        self.stage = WsScanStage::Header {
                            buf: [0u8; 14],
                            len: 0,
                        };
                    }
                }
            }
        }
        activity
    }
}

struct TunnelParams {
    token: String,
    data_source: String,
    target_type: String,
    target_id: String,
    grant_id: Option<String>,
    filtered_query: String,
}

fn parse_tunnel_params(raw: &str) -> TunnelParams {
    let mut token = String::new();
    let mut data_source = String::new();
    let mut target_type = String::new();
    let mut target_id = String::new();
    let mut grant_id = None;
    let mut ser = form_urlencoded::Serializer::new(String::new());

    for (k, v) in form_urlencoded::parse(raw.as_bytes()) {
        match k.as_ref() {
            "token" => token = v.to_string(),
            "GUAC_DATA_SOURCE" => data_source = v.to_string(),
            "GUAC_TYPE" => target_type = v.to_string(),
            "GUAC_ID" => target_id = v.to_string(),
            "GUAC_ACCESS_GRANT" => {
                let trimmed = v.trim();
                if !trimmed.is_empty() {
                    grant_id = Some(trimmed.to_string());
                }
                continue;
            }
            _ => {}
        }
        ser.append_pair(&k, &v);
    }

    TunnelParams {
        token,
        data_source,
        target_type,
        target_id,
        grant_id,
        filtered_query: ser.finish(),
    }
}

fn sanitize_ws_header_val(raw: &str) -> String {
    raw.chars()
        .filter(|&c| c != '\r' && c != '\n' && (c == '\t' || !c.is_control()))
        .collect::<String>()
        .trim()
        .to_string()
}

fn is_valid_ws_key(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 64
        && s.bytes().all(|b| {
            b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'=' | b'-' | b'_')
        })
}

/// GET /websocket-tunnel
/// Enforces access grants and idle timeouts in-flight over WebSocket tunnel connections.
pub async fn proxy_websocket_tunnel(
    State(state): State<AppState>,
    req: Request,
) -> Response {
    let headers = req.headers().clone();
    let uri = req.uri().clone();
    let raw_query = uri.query().unwrap_or("");
    let actor_ip = extract_client_ip(&headers);
    let parsed = parse_tunnel_params(raw_query);

    let (user, _policy) = match authorize_tunnel_connect(
        &state,
        &parsed.token,
        &parsed.data_source,
        &parsed.target_type,
        &parsed.target_id,
        parsed.grant_id.as_deref(),
        &actor_ip,
    )
    .await
    {
        Ok(res) => res,
        Err(reject) => return reject.into_response(),
    };

    let ws_key = match headers
        .get("sec-websocket-key")
        .and_then(|v| v.to_str().ok())
        .map(sanitize_ws_header_val)
    {
        Some(k) if is_valid_ws_key(&k) => k,
        _ => {
            return (
                StatusCode::BAD_REQUEST,
                "Missing or invalid Sec-WebSocket-Key header",
            )
                .into_response();
        }
    };
    let ws_ver = headers
        .get("sec-websocket-version")
        .and_then(|v| v.to_str().ok())
        .map(sanitize_ws_header_val)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "13".to_string());
    let ws_proto = headers
        .get("sec-websocket-protocol")
        .and_then(|v| v.to_str().ok())
        .map(sanitize_ws_header_val)
        .filter(|s| !s.is_empty());

    let Ok(base_url) = Url::parse(&state.config.guacamole_url) else {
        return (StatusCode::BAD_GATEWAY, "Invalid GUACAMOLE_URL configuration").into_response();
    };
    let Some(host) = base_url.host_str() else {
        return (StatusCode::BAD_GATEWAY, "GUACAMOLE_URL missing host").into_response();
    };
    let port = base_url.port_or_known_default().unwrap_or(8080);
    let host_hdr = match base_url.port() {
        Some(p) => format!("{host}:{p}"),
        None => host.to_string(),
    };
    let base_path = base_url.path().trim_end_matches('/');

    let mut upstream = match tokio::time::timeout(
        Duration::from_secs(10),
        TcpStream::connect((host, port)),
    )
    .await
    {
        Ok(Ok(s)) => s,
        Ok(Err(err)) => {
            tracing::error!(error = %err, "Failed to connect to upstream Guacamole WebSocket");
            return (StatusCode::BAD_GATEWAY, "Unable to reach Guacamole tunnel").into_response();
        }
        Err(_) => {
            tracing::error!("Timed out connecting to upstream Guacamole WebSocket");
            return (
                StatusCode::GATEWAY_TIMEOUT,
                "Timed out reaching Guacamole tunnel",
            )
                .into_response();
        }
    };
    let _ = upstream.set_nodelay(true);

    // Deliberately omit Sec-WebSocket-Extensions so permessage-deflate is never negotiated
    // and client->server frames stay uncompressed UTF-8 Guacamole instructions.
    let mut handshake = format!(
        "GET {base_path}/websocket-tunnel?{} HTTP/1.1\r\n\
         Host: {host_hdr}\r\n\
         Upgrade: websocket\r\n\
         Connection: Upgrade\r\n\
         Sec-WebSocket-Key: {ws_key}\r\n\
         Sec-WebSocket-Version: {ws_ver}\r\n",
        parsed.filtered_query
    );
    if let Some(proto) = &ws_proto {
        handshake.push_str(&format!("Sec-WebSocket-Protocol: {proto}\r\n"));
    }
    if let Some(cookie) = headers
        .get("cookie")
        .and_then(|v| v.to_str().ok())
        .map(sanitize_ws_header_val)
        .filter(|s| !s.is_empty())
    {
        handshake.push_str(&format!("Cookie: {cookie}\r\n"));
    }
    if let Some(ua) = headers
        .get("user-agent")
        .and_then(|v| v.to_str().ok())
        .map(sanitize_ws_header_val)
        .filter(|s| !s.is_empty())
    {
        handshake.push_str(&format!("User-Agent: {ua}\r\n"));
    }
    if let Some(xff) = headers
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
        .map(sanitize_ws_header_val)
        .filter(|s| !s.is_empty())
    {
        handshake.push_str(&format!("X-Forwarded-For: {xff}\r\n"));
    } else {
        let safe_ip = sanitize_ws_header_val(&actor_ip);
        if !safe_ip.is_empty() {
            handshake.push_str(&format!("X-Forwarded-For: {safe_ip}\r\n"));
        }
    }
    if let Some(xfp) = headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .map(sanitize_ws_header_val)
        .filter(|s| !s.is_empty())
    {
        handshake.push_str(&format!("X-Forwarded-Proto: {xfp}\r\n"));
    }
    handshake.push_str("\r\n");

    let (header_end, resp_buf) = match tokio::time::timeout(Duration::from_secs(15), async {
        if let Err(err) = upstream.write_all(handshake.as_bytes()).await {
            tracing::error!(error = %err, "Failed to send WebSocket upgrade to Guacamole");
            return Err(
                (StatusCode::BAD_GATEWAY, "Failed upstream WebSocket handshake").into_response(),
            );
        }

        // Read upstream HTTP/1.1 101 response headers (preserving any trailing WebSocket frame bytes).
        let mut resp_buf = Vec::with_capacity(2048);
        let mut tmp = [0u8; 2048];
        let header_end = loop {
            match upstream.read(&mut tmp).await {
                Ok(0) => {
                    return Err((
                        StatusCode::BAD_GATEWAY,
                        "Upstream closed WebSocket handshake",
                    )
                        .into_response());
                }
                Ok(n) => {
                    resp_buf.extend_from_slice(&tmp[..n]);
                    if let Some(pos) = resp_buf.windows(4).position(|w| w == b"\r\n\r\n") {
                        break pos + 4;
                    }
                    if resp_buf.len() > 16384 {
                        return Err((
                            StatusCode::BAD_GATEWAY,
                            "Upstream WebSocket headers too large",
                        )
                            .into_response());
                    }
                }
                Err(err) => {
                    tracing::error!(error = %err, "Error reading upstream WebSocket handshake");
                    return Err((
                        StatusCode::BAD_GATEWAY,
                        "Upstream WebSocket handshake error",
                    )
                        .into_response());
                }
            }
        };
        Ok((header_end, resp_buf))
    })
    .await
    {
        Ok(Ok(res)) => res,
        Ok(Err(resp)) => return resp,
        Err(_) => {
            tracing::error!("Timed out waiting for upstream WebSocket handshake");
            return (
                StatusCode::GATEWAY_TIMEOUT,
                "Upstream WebSocket handshake timed out",
            )
                .into_response();
        }
    };

    let header_bytes = &resp_buf[..header_end];
    let leftover = resp_buf[header_end..].to_vec();

    let mut parsed_headers = [httparse::EMPTY_HEADER; 64];
    let mut parsed_resp = httparse::Response::new(&mut parsed_headers);
    if parsed_resp.parse(header_bytes).is_err() {
        return (StatusCode::BAD_GATEWAY, "Malformed upstream WebSocket response").into_response();
    }

    let status_code = parsed_resp.code.unwrap_or(502);
    if status_code != 101 {
        let mut err_res = Response::new(Body::from(leftover));
        *err_res.status_mut() =
            StatusCode::from_u16(status_code).unwrap_or(StatusCode::BAD_GATEWAY);
        for h in parsed_resp.headers.iter() {
            if let (Ok(name), Ok(val)) = (
                HeaderName::from_bytes(h.name.as_bytes()),
                HeaderValue::from_bytes(h.value),
            ) {
                err_res.headers_mut().append(name, val);
            }
        }
        return err_res;
    }

    let mut ws_accept: Option<HeaderValue> = None;
    let mut ws_resp_proto: Option<HeaderValue> = None;
    for h in parsed_resp.headers.iter() {
        if h.name.eq_ignore_ascii_case("sec-websocket-accept") {
            ws_accept = HeaderValue::from_bytes(h.value).ok();
        } else if h.name.eq_ignore_ascii_case("sec-websocket-protocol") {
            ws_resp_proto = HeaderValue::from_bytes(h.value).ok();
        }
    }

    let on_upgrade = hyper::upgrade::on(req);

    let session_id = format!("ws-{}", Uuid::new_v4());
    let tracker = Arc::new(ActiveTunnelTracker::new(
        session_id.clone(),
        user.username.clone(),
        hash_token(&parsed.token),
        parsed.data_source.clone(),
        parsed.target_type.clone(),
        parsed.target_id.clone(),
        actor_ip.clone(),
    ));

    crate::cluster::register_active_tunnel(&state, tracker.clone()).await;

    let start_event = if parsed.target_type == "a" {
        "SESSION_JOINED"
    } else {
        "SESSION_STARTED"
    };
    let target_label = format!("{}:{}:{}", parsed.data_source, parsed.target_type, parsed.target_id);
    record_audit_event(
        &state,
        start_event,
        &user.username,
        &actor_ip,
        "session",
        &target_label,
        if parsed.target_type == "a" {
            "Joined active remote session"
        } else {
            "Opened WebSocket tunnel session"
        },
        json!({
            "tunnelSessionId": session_id,
            "dataSource": parsed.data_source,
            "targetType": parsed.target_type,
            "targetId": parsed.target_id,
            "transport": "websocket",
        }),
    )
    .await;

    let state_bg = state.clone();
    let tracker_bg = tracker.clone();
    let target_label_bg = target_label.clone();

    tokio::spawn(async move {
        let upgraded = match on_upgrade.await {
            Ok(io) => io,
            Err(err) => {
                tracing::warn!(error = %err, "Client WebSocket upgrade failed");
                crate::cluster::unregister_active_tunnel(&state_bg, &tracker_bg.session_id).await;
                return;
            }
        };

        let client_io = hyper_util::rt::TokioIo::new(upgraded);
        let (mut client_read, mut client_write) = tokio::io::split(client_io);
        let (mut up_read, mut up_write) = tokio::io::split(upstream);

        if !leftover.is_empty() && client_write.write_all(&leftover).await.is_err() {
            crate::cluster::unregister_active_tunnel(&state_bg, &tracker_bg.session_id).await;
            return;
        }

        let tracker_c2u = tracker_bg.clone();
        let mut c2u = tokio::spawn(async move {
            let mut scanner = WsClientFrameScanner::new();
            let mut buf = [0u8; 16384];
            loop {
                match client_read.read(&mut buf).await {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        if scanner.observe(&buf[..n]) {
                            tracker_c2u.touch();
                        }
                        if up_write.write_all(&buf[..n]).await.is_err() {
                            break;
                        }
                    }
                }
            }
            let _ = up_write.shutdown().await;
        });

        let (close_tx, mut close_rx) = tokio::sync::oneshot::channel::<&'static [u8]>();
        let mut close_tx = Some(close_tx);

        let mut u2c = tokio::spawn(async move {
            let mut buf = [0u8; 16384];
            loop {
                tokio::select! {
                    biased;
                    reason_res = &mut close_rx => {
                        let code_bytes = reason_res.unwrap_or(b"522");
                        // Send unmasked RFC 6455 Close frame: status 1000 + Guacamole reason code bytes
                        let mut close_frame = Vec::with_capacity(4 + code_bytes.len());
                        close_frame.extend_from_slice(&[0x88, (2 + code_bytes.len()) as u8, 0x03, 0xe8]);
                        close_frame.extend_from_slice(code_bytes);
                        let _ = client_write.write_all(&close_frame).await;
                        let _ = client_write.shutdown().await;
                        break;
                    }
                    res = up_read.read(&mut buf) => {
                        match res {
                            Ok(0) | Err(_) => break,
                            Ok(n) => {
                                if client_write.write_all(&buf[..n]).await.is_err() {
                                    break;
                                }
                            }
                        }
                    }
                }
            }
            client_write
        });

        let mut timed_out = false;
        let mut force_killed = false;
        let mut idle_tick = tokio::time::interval(Duration::from_secs(5));
        idle_tick.tick().await;

        let client_writer_opt = loop {
            tokio::select! {
                _ = &mut c2u => {
                    u2c.abort();
                    break None;
                }
                res = &mut u2c => {
                    c2u.abort();
                    break res.ok();
                }
                _ = tracker_bg.kill_notify.notified() => {
                    force_killed = true;
                    c2u.abort();
                    if let Some(tx) = close_tx.take() {
                        // 519 (0x0207) / 513 (0x0201) = server closed connection by operator
                        let _ = tx.send(b"513");
                    }
                    let _ = u2c.await;
                    break None;
                }
                _ = idle_tick.tick() => {
                    if let Ok(pol) = state_bg.get_security_policy().await {
                        if pol.idle_timeout_minutes > 0 {
                            let limit_ms = (pol.idle_timeout_minutes as u64 * 60 + 5) * 1000;
                            if tracker_bg.idle_elapsed_ms() >= limit_ms {
                                timed_out = true;
                                c2u.abort();
                                if let Some(tx) = close_tx.take() {
                                    let _ = tx.send(b"522");
                                }
                                let _ = u2c.await;
                                break None;
                            }
                        }
                    }
                }
            }
        };

        if let Some(mut cw) = client_writer_opt {
            let _ = cw.shutdown().await;
        }

        crate::cluster::unregister_active_tunnel(&state_bg, &tracker_bg.session_id).await;

        let duration_secs = tracker_bg.started_at.elapsed().as_secs();
        if timed_out {
            record_audit_event(
                &state_bg,
                "SESSION_IDLE_TIMEOUT",
                &tracker_bg.username,
                &tracker_bg.actor_ip,
                "session",
                &target_label_bg,
                "Server terminated idle WebSocket tunnel session",
                json!({
                    "tunnelSessionId": tracker_bg.session_id,
                    "durationSecs": duration_secs,
                    "statusCode": 522,
                }),
            )
            .await;
        } else if force_killed {
            // SESSION_TERMINATED is already recorded by the SOC terminate endpoint.
            tracing::info!(
                session_id = %tracker_bg.session_id,
                username = %tracker_bg.username,
                duration_secs,
                "WebSocket tunnel closed by SOC forced disconnect"
            );
        } else {
            record_audit_event(
                &state_bg,
                "SESSION_ENDED",
                &tracker_bg.username,
                &tracker_bg.actor_ip,
                "session",
                &target_label_bg,
                "WebSocket tunnel session closed",
                json!({
                    "tunnelSessionId": tracker_bg.session_id,
                    "durationSecs": duration_secs,
                }),
            )
            .await;
        }
    });

    let mut response = Response::new(Body::empty());
    *response.status_mut() = StatusCode::SWITCHING_PROTOCOLS;
    let out_headers = response.headers_mut();
    out_headers.insert(header_name("upgrade"), HeaderValue::from_static("websocket"));
    out_headers.insert(header_name("connection"), HeaderValue::from_static("Upgrade"));
    if let Some(acc) = ws_accept {
        out_headers.insert(header_name("sec-websocket-accept"), acc);
    }
    if let Some(proto) = ws_resp_proto {
        out_headers.insert(header_name("sec-websocket-protocol"), proto);
    }
    response
}

fn header_name(name: &'static str) -> HeaderName {
    HeaderName::from_static(name)
}

/// ANY /tunnel
/// Enforces access grants on `?connect` and server-side idle timeout on `?read:` / `?write:`.
pub async fn proxy_http_tunnel(State(state): State<AppState>, req: Request) -> Response {
    let (parts, body) = req.into_parts();
    let method = parts.method;
    let headers = parts.headers;
    let uri = parts.uri;
    let query = uri.query().unwrap_or("");
    let actor_ip = extract_client_ip(&headers);

    if query == "connect" && method == Method::POST {
        let Ok(collected) = body.collect().await else {
            return (StatusCode::BAD_REQUEST, "Invalid tunnel connect request body").into_response();
        };
        let bytes = collected.to_bytes();
        if bytes.len() > MAX_FORM_BODY_BYTES {
            return (StatusCode::PAYLOAD_TOO_LARGE, "Tunnel connect payload too large").into_response();
        }
        let body_str = String::from_utf8_lossy(&bytes);
        let parsed = parse_tunnel_params(&body_str);

        let (user, _policy) = match authorize_tunnel_connect(
            &state,
            &parsed.token,
            &parsed.data_source,
            &parsed.target_type,
            &parsed.target_id,
            parsed.grant_id.as_deref(),
            &actor_ip,
        )
        .await
        {
            Ok(ok) => ok,
            Err(reject) => return reject.into_response(),
        };

        let upstream_url = format!("{}/tunnel?connect", state.config.guacamole_url);
        let mut builder = state
            .proxy_http
            .post(&upstream_url)
            .body(parsed.filtered_query);
        builder = forward_request_headers(builder, &headers, &actor_ip, true);
        builder = builder.header("content-type", "application/x-www-form-urlencoded; charset=UTF-8");

        let resp = match builder.send().await {
            Ok(r) => r,
            Err(err) => {
                tracing::error!(error = %err, "HTTP tunnel connect failed");
                return (StatusCode::BAD_GATEWAY, "Guacamole HTTP tunnel unreachable").into_response();
            }
        };

        let status = resp.status();
        let resp_headers = resp.headers().clone();
        let resp_bytes = resp.bytes().await.unwrap_or_default();

        if status.is_success() {
            let uuid = String::from_utf8_lossy(&resp_bytes).trim().to_string();
            if !uuid.is_empty() {
                let tracker = Arc::new(ActiveTunnelTracker::new(
                    uuid.clone(),
                    user.username.clone(),
                    hash_token(&parsed.token),
                    parsed.data_source.clone(),
                    parsed.target_type.clone(),
                    parsed.target_id.clone(),
                    actor_ip.clone(),
                ));
                crate::cluster::register_active_tunnel(&state, tracker).await;

                let start_event = if parsed.target_type == "a" {
                    "SESSION_JOINED"
                } else {
                    "SESSION_STARTED"
                };
                record_audit_event(
                    &state,
                    start_event,
                    &user.username,
                    &actor_ip,
                    "session",
                    &format!("{}:{}:{}", parsed.data_source, parsed.target_type, parsed.target_id),
                    "Opened HTTP tunnel session",
                    json!({
                        "tunnelUuid": uuid,
                        "dataSource": parsed.data_source,
                        "targetType": parsed.target_type,
                        "targetId": parsed.target_id,
                        "transport": "http",
                    }),
                )
                .await;
            }
        }

        return build_buffered_response(status, &resp_headers, resp_bytes);
    }

    if let Some(rest) = query.strip_prefix("write:") {
        let uuid = rest.split(':').next().unwrap_or("");
        if let Some(reject) = check_http_tunnel_idle(&state, uuid).await {
            return reject.into_response();
        }
        let Ok(collected) = body.collect().await else {
            return (StatusCode::BAD_REQUEST, "Invalid tunnel write body").into_response();
        };
        let bytes = collected.to_bytes();
        let text = String::from_utf8_lossy(&bytes);
        if has_user_activity_instruction(&text) {
            let guard = state.active_tunnels.read().await;
            if let Some(tracker) = guard.get(uuid) {
                tracker.touch();
            }
        }

        let upstream_url = format!("{}/tunnel?{}", state.config.guacamole_url, query);
        let mut builder = state.proxy_http.request(method, &upstream_url).body(bytes);
        builder = forward_request_headers(builder, &headers, &actor_ip, true);
        return match builder.send().await {
            Ok(resp) => stream_reqwest_response(resp),
            Err(err) => {
                tracing::error!(error = %err, "HTTP tunnel write proxy failed");
                (StatusCode::BAD_GATEWAY, "Guacamole HTTP tunnel unreachable").into_response()
            }
        };
    }

    if let Some(rest) = query.strip_prefix("read:") {
        let uuid = rest.split(':').next().unwrap_or("");
        if let Some(reject) = check_http_tunnel_idle(&state, uuid).await {
            return reject.into_response();
        }
    }

    let suffix = if query.is_empty() {
        String::new()
    } else {
        format!("?{query}")
    };
    let upstream_url = format!("{}/tunnel{suffix}", state.config.guacamole_url);
    let stream = reqwest::Body::wrap_stream(body.into_data_stream());
    let mut builder = state.proxy_http.request(method, &upstream_url).body(stream);
    builder = forward_request_headers(builder, &headers, &actor_ip, false);

    match builder.send().await {
        Ok(resp) => stream_reqwest_response(resp),
        Err(err) => {
            tracing::error!(error = %err, "HTTP tunnel proxy failed");
            (StatusCode::BAD_GATEWAY, "Guacamole HTTP tunnel unreachable").into_response()
        }
    }
}

async fn check_http_tunnel_idle(state: &AppState, uuid: &str) -> Option<TunnelReject> {
    if uuid.is_empty() {
        return None;
    }
    let tracker = {
        let guard = state.active_tunnels.read().await;
        guard.get(uuid).cloned()
    }?;
    if tracker.is_killed() {
        crate::cluster::unregister_active_tunnel(state, uuid).await;
        return Some(TunnelReject {
            status: StatusCode::BAD_REQUEST,
            guac_code: 513,
            message: "Session terminated by administrator",
        });
    }
    let pol = state.get_security_policy().await.ok()?;
    if pol.idle_timeout_minutes > 0 {
        let limit_ms = (pol.idle_timeout_minutes as u64 * 60 + 5) * 1000;
        if tracker.idle_elapsed_ms() >= limit_ms {
            crate::cluster::unregister_active_tunnel(state, uuid).await;
            record_audit_event(
                state,
                "SESSION_IDLE_TIMEOUT",
                &tracker.username,
                &tracker.actor_ip,
                "session",
                &format!("{}:{}:{}", tracker.data_source, tracker.target_type, tracker.target_id),
                "Server terminated idle HTTP tunnel session",
                json!({
                    "tunnelUuid": uuid,
                    "durationSecs": tracker.started_at.elapsed().as_secs(),
                    "statusCode": 522,
                }),
            )
            .await;
            return Some(TunnelReject {
                status: StatusCode::BAD_REQUEST,
                guac_code: 522,
                message: "Session closed due to inactivity",
            });
        }
    }
    None
}

/// ANY /api/{*path}
/// Proxies Guacamole REST API while enforcing recording parameters and auditing auth/CRUD/file activity.
pub async fn proxy_guac_api(State(state): State<AppState>, req: Request) -> Response {
    let (parts, body) = req.into_parts();
    let method = parts.method;
    let headers = parts.headers;
    let uri = parts.uri;
    let raw_path = uri.path();
    let raw_query = uri.query();
    let actor_ip = extract_client_ip(&headers);

    let upstream_url = match raw_query {
        Some(q) if !q.is_empty() => format!("{}{}?{}", state.config.guacamole_url, raw_path, q),
        _ => format!("{}{}", state.config.guacamole_url, raw_path),
    };

    let rel = raw_path.strip_prefix("/api").unwrap_or(raw_path).trim_start_matches('/');
    let segments: Vec<String> = rel
        .split('/')
        .filter(|s| !s.is_empty())
        .map(|s| {
            form_urlencoded::parse(format!("x={s}").as_bytes())
                .next()
                .map(|(_, v)| v.into_owned())
                .unwrap_or_else(|| s.to_string())
        })
        .collect();
    let seg_refs: Vec<&str> = segments.iter().map(String::as_str).collect();

    let token = extract_request_token(&headers, raw_query);

    // 1. POST /api/tokens — Login / MFA / Share-key authentication audit
    if method == Method::POST && seg_refs.as_slice() == ["tokens"] {
        return handle_tokens_post(&state, &upstream_url, &headers, body, &actor_ip).await;
    }

    // 2. DELETE /api/session or /api/tokens/{tok} — Logout audit & cache eviction
    if method == Method::DELETE
        && (seg_refs.as_slice() == ["session"]
            || (seg_refs.len() == 2 && seg_refs[0] == "tokens"))
    {
        let logout_tok = if seg_refs.len() == 2 && seg_refs[0] == "tokens" {
            Some(seg_refs[1].to_string())
        } else {
            token.clone()
        };
        let resolved_user = match logout_tok.as_deref() {
            Some(t) => verify_token_str(&state, t, &actor_ip).await.ok(),
            None => None,
        };

        let mut builder = state.proxy_http.delete(&upstream_url);
        builder = forward_request_headers(builder, &headers, &actor_ip, true);
        let resp = match builder.send().await {
            Ok(r) => r,
            Err(err) => {
                tracing::error!(error = %err, "Failed DELETE session proxy");
                return (StatusCode::BAD_GATEWAY, "Guacamole API unreachable").into_response();
            }
        };

        if let Some(t) = logout_tok.as_deref() {
            evict_cached_token(&state, t).await;
        }
        if resp.status().is_success() {
            if let Some(u) = resolved_user {
                record_audit_event(
                    &state,
                    "AUTH_LOGOUT",
                    &u.username,
                    &actor_ip,
                    "auth",
                    &u.data_source,
                    "User signed out",
                    json!({ "dataSource": u.data_source }),
                )
                .await;
            }
        }
        return stream_reqwest_response(resp);
    }

    // Reject revoked, expired, or disabled-account tokens on /api/session/* immediately
    // so requests never reach Apache Guacamole's in-memory HashTokenSessionMap.
    if seg_refs.first() == Some(&"session") {
        if let Some(tok) = token.as_deref() {
            match verify_token_str(&state, tok, &actor_ip).await {
                Err(ApiError::AccountDisabled(msg)) | Err(ApiError::Unauthorized(msg)) => {
                    return (
                        StatusCode::UNAUTHORIZED,
                        Json(json!({ "message": msg, "type": "INVALID_CREDENTIALS" })),
                    )
                        .into_response();
                }
                _ => {}
            }
        }
    }

    // 3. Streaming file upload / download on tunnel streams
    if seg_refs.len() >= 6
        && seg_refs[0] == "session"
        && seg_refs[1] == "tunnels"
        && seg_refs[3] == "streams"
    {
        let tunnel_uuid = seg_refs[2].to_string();
        let stream_index = seg_refs[4].to_string();
        let filename = seg_refs[5..].join("/");

        let stream = reqwest::Body::wrap_stream(body.into_data_stream());
        let mut builder = state.proxy_http.request(method.clone(), &upstream_url).body(stream);
        builder = forward_request_headers(builder, &headers, &actor_ip, false);

        let resp = match builder.send().await {
            Ok(r) => r,
            Err(err) => {
                tracing::error!(error = %err, "Stream proxy failed");
                return (StatusCode::BAD_GATEWAY, "Guacamole stream unreachable").into_response();
            }
        };

        if resp.status().is_success() && (method == Method::POST || method == Method::GET) {
            let username =
                resolve_actor_name(&state, token.as_deref(), Some(&tunnel_uuid), &actor_ip).await;
            if method == Method::POST {
                let should_log = {
                    let guard = state.active_tunnels.read().await;
                    if let Some(t) = guard.get(&tunnel_uuid) {
                        t.mark_stream_logged(&format!("up:{stream_index}:{filename}")).await
                    } else {
                        true
                    }
                };
                if should_log {
                    record_audit_event(
                        &state,
                        "FILE_UPLOADED",
                        &username,
                        &actor_ip,
                        "file",
                        &filename,
                        "Uploaded file into remote session",
                        json!({
                            "tunnelUuid": tunnel_uuid,
                            "streamIndex": stream_index,
                        }),
                    )
                    .await;
                }
            } else {
                record_audit_event(
                    &state,
                    "FILE_DOWNLOADED",
                    &username,
                    &actor_ip,
                    "file",
                    &filename,
                    "Downloaded file from remote session",
                    json!({
                        "tunnelUuid": tunnel_uuid,
                        "streamIndex": stream_index,
                    }),
                )
                .await;
            }
        }

        return stream_reqwest_response(resp);
    }

    // 4. Connection CRUD with mandatory recording enforcement
    if seg_refs.len() >= 4
        && seg_refs[0] == "session"
        && seg_refs[1] == "data"
        && seg_refs[3] == "connections"
        && matches!(method, Method::POST | Method::PUT | Method::PATCH)
    {
        return handle_connection_mutation(
            &state,
            &method,
            &upstream_url,
            &headers,
            body,
            &seg_refs,
            token.as_deref(),
            &actor_ip,
        )
        .await;
    }

    // 5. GET / HEAD requests -> redact vault secrets on bound connection parameter reads, stream everything else
    if method == Method::GET || method == Method::HEAD {
        if method == Method::GET
            && seg_refs.len() == 6
            && seg_refs[0] == "session"
            && seg_refs[1] == "data"
            && seg_refs[3] == "connections"
            && seg_refs[5] == "parameters"
        {
            let ds = seg_refs[2];
            let conn_id = seg_refs[4];
            if is_connection_bound_to_credential(&state, ds, conn_id).await {
                let mut builder = state.proxy_http.get(&upstream_url);
                // Strip accept-encoding so JSON payload can be inspected and redacted cleanly.
                builder = forward_request_headers(builder, &headers, &actor_ip, true);
                let resp = match builder.send().await {
                    Ok(r) => r,
                    Err(err) => {
                        tracing::error!(error = %err, "Connection parameters GET proxy failed");
                        return (StatusCode::BAD_GATEWAY, "Guacamole API unreachable")
                            .into_response();
                    }
                };
                let status = resp.status();
                let resp_headers = resp.headers().clone();
                let mut resp_bytes = resp.bytes().await.unwrap_or_default();
                if status.is_success() {
                    if let Ok(mut val) = serde_json::from_slice::<Value>(&resp_bytes) {
                        redact_shared_credential_secrets(&mut val);
                        if let Ok(encoded) = serde_json::to_vec(&val) {
                            resp_bytes = Bytes::from(encoded);
                        }
                    }
                }
                return build_buffered_response(status, &resp_headers, resp_bytes);
            }
        }

        // Index recording UUIDs from admin history responses so read-only Auditors can play recordings.
        if method == Method::GET
            && seg_refs.len() == 5
            && seg_refs[0] == "session"
            && seg_refs[1] == "data"
            && seg_refs[3] == "history"
            && seg_refs[4] == "connections"
        {
            let ds = seg_refs[2].to_string();
            let mut builder = state.proxy_http.get(&upstream_url);
            builder = forward_request_headers(builder, &headers, &actor_ip, true);
            let resp = match builder.send().await {
                Ok(r) => r,
                Err(err) => {
                    tracing::error!(error = %err, "History GET proxy failed");
                    return (StatusCode::BAD_GATEWAY, "Guacamole API unreachable").into_response();
                }
            };
            let status = resp.status();
            let resp_headers = resp.headers().clone();
            let resp_bytes = resp.bytes().await.unwrap_or_default();
            if status.is_success() {
                index_history_recordings_from_json(&state, &ds, &resp_bytes).await;
            }
            return build_buffered_response(status, &resp_headers, resp_bytes);
        }

        let mut builder = state.proxy_http.request(method.clone(), &upstream_url);
        builder = forward_request_headers(builder, &headers, &actor_ip, false);

        let resp = match builder.send().await {
            Ok(r) => r,
            Err(err) => {
                tracing::error!(error = %err, "API GET proxy failed");
                return (StatusCode::BAD_GATEWAY, "Guacamole API unreachable").into_response();
            }
        };

        if resp.status().is_success() && method == Method::GET {
            if seg_refs.len() == 6
                && seg_refs[0] == "session"
                && seg_refs[1] == "tunnels"
                && seg_refs[3] == "activeConnection"
                && seg_refs[4] == "sharingCredentials"
            {
                let tunnel_uuid = seg_refs[2];
                let profile_id = seg_refs[5];
                let actor =
                    resolve_actor_name(&state, token.as_deref(), Some(tunnel_uuid), &actor_ip).await;
                record_audit_event(
                    &state,
                    "SESSION_SHARE_LINK_CREATED",
                    &actor,
                    &actor_ip,
                    "sharing_profile",
                    profile_id,
                    "Generated session sharing credentials",
                    json!({ "tunnelUuid": tunnel_uuid, "profileId": profile_id }),
                )
                .await;
            } else if seg_refs.len() == 8
                && seg_refs[0] == "session"
                && seg_refs[1] == "data"
                && seg_refs[3] == "history"
                && seg_refs[4] == "connections"
                && seg_refs[6] == "logs"
            {
                let ds = seg_refs[2];
                let hist_id = seg_refs[5];
                let log_name = seg_refs[7];
                let actor = resolve_actor_name(&state, token.as_deref(), None, &actor_ip).await;
                record_audit_event(
                    &state,
                    "RECORDING_VIEWED",
                    &actor,
                    &actor_ip,
                    "recording",
                    hist_id,
                    "Accessed session recording playback",
                    json!({ "dataSource": ds, "logName": log_name }),
                )
                .await;
            }
        }

        return stream_reqwest_response(resp);
    }

    // 6. Remaining mutations (users, groups, permissions, activeConnections kill, etc.)
    let Ok(collected) = body.collect().await else {
        return (StatusCode::BAD_REQUEST, "Unable to read request body").into_response();
    };
    let req_bytes = collected.to_bytes();
    if req_bytes.len() > MAX_JSON_BODY_BYTES {
        return (StatusCode::PAYLOAD_TOO_LARGE, "Request body too large").into_response();
    }

    let actor_user = match token.as_deref() {
        Some(t) => verify_token_str(&state, t, &actor_ip).await.ok(),
        None => None,
    };

    let mut builder = state
        .proxy_http
        .request(method.clone(), &upstream_url)
        .body(req_bytes.clone());
    builder = forward_request_headers(builder, &headers, &actor_ip, false);

    let resp = match builder.send().await {
        Ok(r) => r,
        Err(err) => {
            tracing::error!(error = %err, "API mutation proxy failed");
            return (StatusCode::BAD_GATEWAY, "Guacamole API unreachable").into_response();
        }
    };

    if resp.status().is_success() {
        audit_data_mutation(
            &state,
            &method,
            &seg_refs,
            &headers,
            &req_bytes,
            actor_user.as_ref(),
            &actor_ip,
        )
        .await;
    }

    stream_reqwest_response(resp)
}

fn too_many_requests_response(retry_after_secs: u64) -> Response {
    let secs = retry_after_secs.max(1);
    let mut resp = (
        StatusCode::TOO_MANY_REQUESTS,
        Json(json!({
            "message": format!("Too many authentication attempts. Please wait {secs} seconds and try again."),
            "type": "TOO_MANY_REQUESTS",
            "retryAfterSeconds": secs,
        })),
    )
        .into_response();
    if let Ok(val) = HeaderValue::from_str(&secs.to_string()) {
        resp.headers_mut().insert(axum::http::header::RETRY_AFTER, val);
    }
    resp
}

async fn handle_tokens_post(
    state: &AppState,
    upstream_url: &str,
    headers: &HeaderMap,
    body: Body,
    actor_ip: &str,
) -> Response {
    let Ok(collected) = body.collect().await else {
        return (StatusCode::BAD_REQUEST, "Invalid authentication payload").into_response();
    };
    let bytes = collected.to_bytes();
    if bytes.len() > MAX_FORM_BODY_BYTES {
        return (StatusCode::PAYLOAD_TOO_LARGE, "Authentication payload too large").into_response();
    }

    let mut has_username = false;
    let mut has_key = false;
    let mut has_token = false;
    let mut attempted_username: Option<String> = None;
    let mut attempted_password: Option<String> = None;
    let mut submitted_token: Option<String> = None;

    for (k, v) in form_urlencoded::parse(&bytes) {
        match k.as_ref() {
            "username" => {
                has_username = true;
                let trimmed = v.trim();
                if !trimmed.is_empty() {
                    attempted_username = Some(trimmed.to_string());
                }
            }
            "password" => {
                if !v.is_empty() {
                    attempted_password = Some(v.to_string());
                }
            }
            "key" => has_key = true,
            "token" => {
                has_token = true;
                let trimmed = v.trim();
                if !trimmed.is_empty() {
                    submitted_token = Some(trimmed.to_string());
                }
            }
            _ => {}
        }
    }

    let is_pure_revalidate = has_token && !has_username && !has_key;
    let rate_ip = if actor_ip.is_empty() { "unknown" } else { actor_ip };

    if is_pure_revalidate {
        let reval_limit = state.config.auth_rate_limit_per_min.saturating_mul(6).max(120);
        if let Err(retry_after) = state.rate_limiter.check_rate(
            &format!("reval:{rate_ip}"),
            reval_limit,
            Duration::from_secs(60),
        ) {
            return too_many_requests_response(retry_after);
        }
        if let Some(tok) = submitted_token.as_deref() {
            if state.is_token_revoked(&hash_token(tok)).await {
                let revoke_url = format!("{upstream_url}/{tok}");
                let http = state.http.clone();
                tokio::spawn(async move {
                    let _ = http.delete(&revoke_url).send().await;
                });
                return (
                    StatusCode::UNAUTHORIZED,
                    Json(json!({
                        "message": "This user account has been disabled or signed out.",
                        "type": "INVALID_CREDENTIALS"
                    })),
                )
                    .into_response();
            }
        }
    } else {
        if let Err(retry_after) = state.rate_limiter.check_rate(
            &format!("auth:{rate_ip}"),
            state.config.auth_rate_limit_per_min,
            Duration::from_secs(60),
        ) {
            let audit_key = format!("auth_rate:{rate_ip}");
            if state.rate_limiter.should_audit_rate_limit(&audit_key) {
                record_audit_event(
                    state,
                    "AUTH_RATE_LIMITED",
                    attempted_username.as_deref().unwrap_or("unknown"),
                    actor_ip,
                    "auth",
                    rate_ip,
                    "Rate-limited authentication attempts",
                    json!({ "retryAfterSeconds": retry_after, "scope": "ip_rate" }),
                )
                .await;
            }
            return too_many_requests_response(retry_after);
        }

        if let Err(retry_after) = state
            .rate_limiter
            .check_auth_lockout(rate_ip, attempted_username.as_deref())
        {
            let target_user = attempted_username.as_deref().unwrap_or("unknown");
            let audit_key = format!("auth_lock:{rate_ip}:{}", target_user.to_ascii_lowercase());
            if state.rate_limiter.should_audit_rate_limit(&audit_key) {
                record_audit_event(
                    state,
                    "AUTH_RATE_LIMITED",
                    target_user,
                    actor_ip,
                    "auth",
                    target_user,
                    "Temporarily locked out after repeated failed logins",
                    json!({ "retryAfterSeconds": retry_after, "scope": "lockout" }),
                )
                .await;
            }
            return too_many_requests_response(retry_after);
        }
    }

    // Attempt real UI-managed LDAP authentication before falling back to local Guacamole auth.
    if has_username && !has_key && !has_token {
        if let (Some(u), Some(p)) = (attempted_username.as_deref(), attempted_password.as_deref()) {
            if let Some(ldap_result) = sso::try_ldap_login(state, u, p, actor_ip).await {
                match ldap_result {
                    Ok(auth_json) => {
                        state.rate_limiter.clear_auth_failures(rate_ip, u);
                        return (StatusCode::OK, Json(auth_json)).into_response();
                    }
                    Err(msg) => {
                        state.rate_limiter.record_auth_failure(rate_ip, Some(u));
                        record_audit_event(
                            state,
                            "AUTH_LOGIN_FAILED",
                            u,
                            actor_ip,
                            "auth",
                            u,
                            &msg,
                            json!({ "authMethod": "ldap" }),
                        )
                        .await;
                        return (
                            StatusCode::FORBIDDEN,
                            Json(json!({ "message": msg, "type": "INVALID_CREDENTIALS" })),
                        )
                            .into_response();
                    }
                }
            }
        }
    }

    let mut builder = state.proxy_http.post(upstream_url).body(bytes);
    builder = forward_request_headers(builder, headers, actor_ip, true);
    builder = builder.header("content-type", "application/x-www-form-urlencoded");

    let resp = match builder.send().await {
        Ok(r) => r,
        Err(err) => {
            tracing::error!(error = %err, "Upstream /api/tokens unreachable");
            return (StatusCode::BAD_GATEWAY, "Guacamole authentication unreachable")
                .into_response();
        }
    };

    let status = resp.status();
    let resp_headers = resp.headers().clone();
    let resp_bytes = resp.bytes().await.unwrap_or_default();

    if is_pure_revalidate {
        if status.is_success() {
            let parsed_json: Value = serde_json::from_slice(&resp_bytes).unwrap_or(Value::Null);
            let res_username = parsed_json
                .get("username")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            let ds = parsed_json
                .get("dataSource")
                .and_then(Value::as_str)
                .unwrap_or("");
            if !res_username.is_empty() {
                let blocked = if ds == state.config.connection_data_source {
                    is_user_disabled_or_deleted_in_db(&state.db, res_username).await
                } else {
                    is_user_disabled_in_db(&state.db, res_username).await
                };
                if matches!(blocked, Ok(true)) {
                    if let Some(tok) = parsed_json
                        .get("authToken")
                        .and_then(Value::as_str)
                        .or(submitted_token.as_deref())
                    {
                        let revoke_url = format!("{upstream_url}/{tok}");
                        let _ = state.http.delete(&revoke_url).send().await;
                        evict_cached_token(state, tok).await;
                    }
                    return (
                        StatusCode::UNAUTHORIZED,
                        Json(json!({
                            "message": "This user account has been disabled.",
                            "type": "INVALID_CREDENTIALS"
                        })),
                    )
                        .into_response();
                }
            }
        } else if status == StatusCode::FORBIDDEN || status == StatusCode::UNAUTHORIZED {
            if let Some(tok) = submitted_token.as_deref() {
                state
                    .mark_token_revoked(hash_token(tok), Duration::from_secs(60))
                    .await;
                let revoke_url = format!("{upstream_url}/{tok}");
                let http = state.http.clone();
                tokio::spawn(async move {
                    let _ = http.delete(&revoke_url).send().await;
                });
            }
            return (
                StatusCode::UNAUTHORIZED,
                Json(json!({
                    "message": "Invalid or expired authentication token.",
                    "type": "INVALID_CREDENTIALS"
                })),
            )
                .into_response();
        }
    } else {
        let parsed_json: Value = serde_json::from_slice(&resp_bytes).unwrap_or(Value::Null);
        if status.is_success() {
            let res_username = parsed_json
                .get("username")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            let ds = parsed_json
                .get("dataSource")
                .and_then(Value::as_str)
                .unwrap_or("");
            if has_key || res_username.is_empty() {
                let actor = if res_username.is_empty() {
                    "anonymous-share"
                } else {
                    res_username
                };
                record_audit_event(
                    state,
                    "AUTH_SHARE_KEY_LOGIN",
                    actor,
                    actor_ip,
                    "auth",
                    ds,
                    "Authenticated using session share key",
                    json!({ "dataSource": ds }),
                )
                .await;
            } else {
                state.rate_limiter.clear_auth_failures(rate_ip, res_username);
                if let Some(u) = attempted_username.as_deref() {
                    state.rate_limiter.clear_auth_failures(rate_ip, u);
                }
                // Enforce "SSO required for non-admins" policy when enabled in Admin UI.
                let enforce_sso = state
                    .get_security_policy()
                    .await
                    .map(|p| p.enforce_sso_for_non_admins)
                    .unwrap_or(false);
                if enforce_sso {
                    if let Some(issued_token) = parsed_json.get("authToken").and_then(Value::as_str) {
                        if let Ok(verified) = verify_token_str(state, issued_token, actor_ip).await {
                            if !verified.is_admin {
                                let revoke_url = format!("{upstream_url}/{issued_token}");
                                let _ = state.http.delete(&revoke_url).send().await;
                                evict_cached_token(state, issued_token).await;
                                record_audit_event(
                                    state,
                                    "AUTH_LOGIN_FAILED",
                                    res_username,
                                    actor_ip,
                                    "auth",
                                    ds,
                                    "Local password login blocked by SSO enforcement policy",
                                    json!({ "dataSource": ds, "errorType": "SSO_REQUIRED" }),
                                )
                                .await;
                                return (
                                    StatusCode::FORBIDDEN,
                                    Json(json!({
                                        "message": "Local password login is disabled by organization policy. Please sign in with SSO.",
                                        "type": "SSO_REQUIRED"
                                    })),
                                )
                                    .into_response();
                            }
                        }
                    }
                }
                record_audit_event(
                    state,
                    "AUTH_LOGIN_SUCCESS",
                    res_username,
                    actor_ip,
                    "auth",
                    ds,
                    "User authenticated successfully",
                    json!({ "dataSource": ds }),
                )
                .await;
            }
        } else {
            let err_type = parsed_json
                .get("type")
                .and_then(Value::as_str)
                .unwrap_or("");
            if err_type != "INSUFFICIENT_CREDENTIALS" {
                state
                    .rate_limiter
                    .record_auth_failure(rate_ip, attempted_username.as_deref());
                let actor = attempted_username.unwrap_or_else(|| {
                    if has_key {
                        "anonymous-share".into()
                    } else {
                        "unknown".into()
                    }
                });
                let reason = if has_key {
                    "Invalid or expired session share key"
                } else {
                    "Authentication failed"
                };
                record_audit_event(
                    state,
                    "AUTH_LOGIN_FAILED",
                    &actor,
                    actor_ip,
                    "auth",
                    &actor,
                    reason,
                    json!({
                        "errorType": err_type,
                        "httpStatus": status.as_u16(),
                    }),
                )
                .await;
            }
        }
    }

    build_buffered_response(status, &resp_headers, resp_bytes)
}

#[allow(clippy::too_many_arguments)]
async fn handle_connection_mutation(
    state: &AppState,
    method: &Method,
    upstream_url: &str,
    headers: &HeaderMap,
    body: Body,
    seg_refs: &[&str],
    token: Option<&str>,
    actor_ip: &str,
) -> Response {
    let policy = match state.get_security_policy().await {
        Ok(p) => p,
        Err(err) => {
            tracing::error!(error = %err, "Failed to verify recording policy during connection mutation");
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                "Unable to verify recording policy",
            )
                .into_response();
        }
    };

    let Ok(collected) = body.collect().await else {
        return (StatusCode::BAD_REQUEST, "Unable to read connection payload").into_response();
    };
    let raw_bytes = collected.to_bytes();
    if raw_bytes.len() > MAX_JSON_BODY_BYTES {
        return (StatusCode::PAYLOAD_TOO_LARGE, "Connection payload too large").into_response();
    }

    let mut json_val: Value = match serde_json::from_slice(&raw_bytes) {
        Ok(v) => v,
        Err(_) => {
            return (StatusCode::BAD_REQUEST, "Malformed JSON payload").into_response();
        }
    };

    let mut single_cred_binding: Option<ResolvedSharedCredential> = None;
    let mut patch_binding_actions: Vec<PatchCredentialAction> = Vec::new();

    if *method == Method::PATCH {
        if let Err(msg) = validate_allowed_protocols_on_patch_array(&json_val, &policy.allowed_protocols) {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({ "message": msg, "type": "BAD_REQUEST" })),
            )
                .into_response();
        }
        match inject_shared_credentials_on_patch_array(state, &mut json_val, token, actor_ip).await {
            Ok(actions) => patch_binding_actions = actions,
            Err((code, msg)) => {
                return (
                    code,
                    Json(json!({ "message": msg, "type": "BAD_REQUEST" })),
                )
                    .into_response();
            }
        }
        sanitize_rdp_sftp_on_patch_array(&mut json_val);
    } else {
        if let Err(msg) = validate_allowed_protocol_on_connection_json(&json_val, &policy.allowed_protocols) {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({ "message": msg, "type": "BAD_REQUEST" })),
            )
                .into_response();
        }
        match inject_shared_credential_on_connection_json(state, &mut json_val, token, actor_ip).await {
            Ok(cred_opt) => single_cred_binding = cred_opt,
            Err((code, msg)) => {
                return (
                    code,
                    Json(json!({ "message": msg, "type": "BAD_REQUEST" })),
                )
                    .into_response();
            }
        }
        sanitize_rdp_sftp_on_connection_json(&mut json_val);
    }

    if policy.enforce_recording {
        if *method == Method::PATCH {
            enforce_recording_on_patch_array(&mut json_val);
        } else {
            enforce_recording_on_connection_json(&mut json_val);
        }
    }

    let forward_bytes = match serde_json::to_vec(&json_val) {
        Ok(v) => Bytes::from(v),
        Err(_) => {
            return (StatusCode::INTERNAL_SERVER_ERROR, "Failed to serialize connection payload")
                .into_response();
        }
    };

    let mut builder = state
        .proxy_http
        .request(method.clone(), upstream_url)
        .body(forward_bytes);
    builder = forward_request_headers(builder, headers, actor_ip, true);
    builder = builder.header("content-type", "application/json");

    let resp = match builder.send().await {
        Ok(r) => r,
        Err(err) => {
            tracing::error!(error = %err, "Connection mutation proxy failed");
            return (StatusCode::BAD_GATEWAY, "Guacamole API unreachable").into_response();
        }
    };

    let status = resp.status();
    let resp_headers = resp.headers().clone();
    let resp_bytes = resp.bytes().await.unwrap_or_default();

    if status.is_success() {
        let actor = resolve_actor_name(state, token, None, actor_ip).await;
        let ds = seg_refs.get(2).copied().unwrap_or("");

        // Persist or clear Shared Account bindings once Guacamole accepts the connection mutation.
        match (method, seg_refs.len()) {
            (&Method::POST, 4) => {
                if let Some(cred) = &single_cred_binding {
                    if let Ok(resp_json) = serde_json::from_slice::<Value>(&resp_bytes) {
                        if let Some(created_id) =
                            resp_json.get("identifier").and_then(Value::as_str)
                        {
                            upsert_connection_credential_binding(
                                state, ds, created_id, &cred.id, &actor,
                            )
                            .await;
                        }
                    }
                }
            }
            (&Method::PUT, 5) => {
                let conn_id = seg_refs[4];
                if let Some(cred) = &single_cred_binding {
                    upsert_connection_credential_binding(state, ds, conn_id, &cred.id, &actor)
                        .await;
                } else {
                    remove_connection_credential_binding(state, ds, conn_id).await;
                }
            }
            (&Method::PATCH, 4) if !patch_binding_actions.is_empty() => {
                let resp_json: Value = serde_json::from_slice(&resp_bytes).unwrap_or(Value::Null);
                let resp_patches = resp_json.get("patches").and_then(Value::as_array);
                for (idx, action) in patch_binding_actions.into_iter().enumerate() {
                    let resp_id = resp_patches
                        .and_then(|arr| arr.get(idx))
                        .and_then(|item| item.get("identifier"))
                        .and_then(Value::as_str);
                    match action {
                        PatchCredentialAction::NoChange => {}
                        PatchCredentialAction::Bind { path_id, cred_id } => {
                            if let Some(conn_id) = resp_id.or(path_id.as_deref()) {
                                upsert_connection_credential_binding(
                                    state, ds, conn_id, &cred_id, &actor,
                                )
                                .await;
                            }
                        }
                        PatchCredentialAction::Unbind { path_id } => {
                            let conn_id = resp_id.unwrap_or(path_id.as_str());
                            remove_connection_credential_binding(state, ds, conn_id).await;
                        }
                    }
                }
            }
            _ => {}
        }

        let (event_type, target_name, reason) = match (method, seg_refs.len()) {
            (&Method::POST, 4) => {
                let created_name = json_val
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("New connection")
                    .to_string();
                (
                    "CONNECTION_CREATED",
                    created_name,
                    "Created connection with mandatory recording",
                )
            }
            (&Method::PUT, 5) => {
                let name = json_val
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or(seg_refs[4])
                    .to_string();
                (
                    "CONNECTION_UPDATED",
                    name,
                    "Updated connection with mandatory recording",
                )
            }
            (&Method::PATCH, 4) => {
                let count = json_val.as_array().map(|a| a.len()).unwrap_or(0);
                (
                    "CONNECTION_BATCH_PATCHED",
                    format!("{count} patch op(s)"),
                    "Batch patched connections with mandatory recording",
                )
            }
            _ => (
                "CONNECTION_UPDATED",
                seg_refs.last().copied().unwrap_or("connection").to_string(),
                "Modified connection",
            ),
        };

        let mut audit_detail = json!({
            "dataSource": ds,
            "protocol": json_val.get("protocol").and_then(Value::as_str),
        });
        if let (Some(cred), Some(detail_obj)) = (&single_cred_binding, audit_detail.as_object_mut())
        {
            detail_obj.insert("credentialId".into(), Value::String(cred.id.clone()));
            detail_obj.insert("credentialName".into(), Value::String(cred.name.clone()));
        }

        record_audit_event(
            state,
            event_type,
            &actor,
            actor_ip,
            "connection",
            &target_name,
            reason,
            audit_detail,
        )
        .await;
    }

    build_buffered_response(status, &resp_headers, resp_bytes)
}

#[derive(Debug)]
enum PatchCredentialAction {
    NoChange,
    Bind {
        path_id: Option<String>,
        cred_id: String,
    },
    Unbind {
        path_id: String,
    },
}

fn redact_shared_credential_secrets(val: &mut Value) {
    if let Some(map) = val.as_object_mut() {
        map.remove("password");
        map.remove("private-key");
        map.remove("passphrase");
    }
}

fn take_credential_sentinel(conn_val: &mut Value) -> Option<String> {
    let params = conn_val.get_mut("parameters")?.as_object_mut()?;
    let raw = params.remove(CREDENTIAL_SENTINEL_PARAM)?;
    raw.as_str().map(|s| s.trim().to_string())
}

async fn require_credential_manager_caller(
    state: &AppState,
    token: Option<&str>,
    actor_ip: &str,
) -> Result<AuthenticatedUser, (StatusCode, String)> {
    let Some(tok) = token.filter(|t| !t.trim().is_empty()) else {
        return Err((
            StatusCode::UNAUTHORIZED,
            "Missing authentication token for shared account resolution.".into(),
        ));
    };
    let user = verify_token_str(state, tok, actor_ip).await.map_err(|_| {
        (
            StatusCode::UNAUTHORIZED,
            "Invalid or expired authentication token.".into(),
        )
    })?;
    if user.is_anonymous {
        return Err((
            StatusCode::FORBIDDEN,
            "Anonymous shared sessions cannot assign shared accounts.".into(),
        ));
    }
    if !user.can_manage_templates {
        return Err((
            StatusCode::FORBIDDEN,
            "Connection creation or administrator permission is required to assign shared accounts.".into(),
        ));
    }
    Ok(user)
}

async fn inject_shared_credential_on_connection_json(
    state: &AppState,
    conn_val: &mut Value,
    token: Option<&str>,
    actor_ip: &str,
) -> Result<Option<ResolvedSharedCredential>, (StatusCode, String)> {
    let Some(cred_id) = take_credential_sentinel(conn_val) else {
        return Ok(None);
    };
    if cred_id.is_empty() {
        return Ok(None);
    }

    let caller = require_credential_manager_caller(state, token, actor_ip).await?;
    let cred = resolve_shared_credential_for_user(state, &cred_id, &caller)
        .await
        .map_err(|e| match e {
            crate::error::ApiError::Forbidden(m) => (StatusCode::FORBIDDEN, m),
            other => (StatusCode::BAD_REQUEST, other.to_string()),
        })?;

    let proto = conn_val
        .get("protocol")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let Some(obj) = conn_val.as_object_mut() else {
        return Ok(None);
    };
    let params_val = obj
        .entry("parameters")
        .or_insert_with(|| Value::Object(Default::default()));
    if !params_val.is_object() {
        *params_val = Value::Object(Default::default());
    }
    if let Some(params_map) = params_val.as_object_mut() {
        apply_shared_credential_to_params(&cred, &proto, params_map)
            .map_err(|msg| (StatusCode::BAD_REQUEST, msg))?;
    }

    Ok(Some(cred))
}

async fn inject_shared_credentials_on_patch_array(
    state: &AppState,
    patch_val: &mut Value,
    token: Option<&str>,
    actor_ip: &str,
) -> Result<Vec<PatchCredentialAction>, (StatusCode, String)> {
    let Some(arr) = patch_val.as_array_mut() else {
        return Ok(Vec::new());
    };

    let mut actions = Vec::with_capacity(arr.len());
    let mut verified_caller: Option<AuthenticatedUser> = None;
    let mut cred_cache: HashMap<String, ResolvedSharedCredential> = HashMap::new();

    for item in arr.iter_mut() {
        let Some(op_obj) = item.as_object_mut() else {
            actions.push(PatchCredentialAction::NoChange);
            continue;
        };
        let op = op_obj
            .get("op")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let path_id = op_obj
            .get("path")
            .and_then(Value::as_str)
            .map(|p| p.trim_start_matches('/').trim().to_string())
            .filter(|s| !s.is_empty());

        if op == "remove" {
            if let Some(id) = path_id {
                actions.push(PatchCredentialAction::Unbind { path_id: id });
            } else {
                actions.push(PatchCredentialAction::NoChange);
            }
            continue;
        }

        if matches!(op.as_str(), "add" | "replace") {
            if let Some(conn_val) = op_obj.get_mut("value") {
                if let Some(cred_id) = take_credential_sentinel(conn_val) {
                    if !cred_id.is_empty() {
                        if verified_caller.is_none() {
                            verified_caller =
                                Some(require_credential_manager_caller(state, token, actor_ip).await?);
                        }
                        let caller = verified_caller.as_ref().unwrap();
                        let cred = if let Some(cached) = cred_cache.get(&cred_id) {
                            cached.clone()
                        } else {
                            let loaded = resolve_shared_credential_for_user(state, &cred_id, caller)
                                .await
                                .map_err(|e| match e {
                                    crate::error::ApiError::Forbidden(m) => {
                                        (StatusCode::FORBIDDEN, m)
                                    }
                                    other => (StatusCode::BAD_REQUEST, other.to_string()),
                                })?;
                            cred_cache.insert(cred_id.clone(), loaded.clone());
                            loaded
                        };

                        let proto = conn_val
                            .get("protocol")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string();
                        if let Some(obj) = conn_val.as_object_mut() {
                            let params_val = obj
                                .entry("parameters")
                                .or_insert_with(|| Value::Object(Default::default()));
                            if !params_val.is_object() {
                                *params_val = Value::Object(Default::default());
                            }
                            if let Some(params_map) = params_val.as_object_mut() {
                                apply_shared_credential_to_params(&cred, &proto, params_map)
                                    .map_err(|msg| (StatusCode::BAD_REQUEST, msg))?;
                            }
                        }

                        actions.push(PatchCredentialAction::Bind {
                            path_id,
                            cred_id: cred.id,
                        });
                        continue;
                    }
                }
                if op == "replace" {
                    if let Some(id) = path_id {
                        actions.push(PatchCredentialAction::Unbind { path_id: id });
                        continue;
                    }
                }
            }
        }

        actions.push(PatchCredentialAction::NoChange);
    }

    Ok(actions)
}

fn is_allowed_protocol(proto: &str, allowed_protocols: &[String]) -> bool {
    let target = proto.trim().to_ascii_lowercase();
    allowed_protocols
        .iter()
        .any(|p| p.trim().eq_ignore_ascii_case(&target))
}

pub fn validate_allowed_protocol_on_connection_json(
    val: &Value,
    allowed_protocols: &[String],
) -> Result<(), String> {
    let Some(obj) = val.as_object() else {
        return Ok(());
    };
    let Some(proto) = obj.get("protocol").and_then(Value::as_str) else {
        return Ok(());
    };
    if !is_allowed_protocol(proto, allowed_protocols) {
        let enabled = allowed_protocols
            .iter()
            .map(|p| p.to_ascii_uppercase())
            .collect::<Vec<_>>()
            .join(", ");
        return Err(format!(
            "Protocol '{proto}' is disabled by organization policy. Enabled protocols: {enabled}."
        ));
    }
    Ok(())
}

fn validate_allowed_protocols_on_patch_array(
    val: &Value,
    allowed_protocols: &[String],
) -> Result<(), String> {
    let Some(arr) = val.as_array() else {
        return Ok(());
    };
    for item in arr {
        let Some(op_obj) = item.as_object() else {
            continue;
        };
        let op = op_obj.get("op").and_then(Value::as_str).unwrap_or("");
        if matches!(op, "add" | "replace") {
            if let Some(v) = op_obj.get("value") {
                validate_allowed_protocol_on_connection_json(v, allowed_protocols)?;
            }
        }
    }
    Ok(())
}

const RDP_SFTP_CONFIG_KEYS: &[&str] = &[
    "sftp-hostname",
    "sftp-username",
    "sftp-password",
    "sftp-private-key",
    "sftp-directory",
    "sftp-root-directory",
];

/// If an RDP connection has no SFTP parameters configured, disable `enable-sftp`
/// and strip stray `sftp-*` keys so guacd does not attempt an SFTP connection.
/// Clipboard and drag-and-drop file transfer in RDP work natively via RDPDR/CLIPRDR.
pub fn sanitize_rdp_sftp_on_connection_json(val: &mut Value) {
    let Some(obj) = val.as_object_mut() else {
        return;
    };
    let is_rdp = obj
        .get("protocol")
        .and_then(Value::as_str)
        .is_some_and(|p| p.trim().eq_ignore_ascii_case("rdp"));
    if !is_rdp {
        return;
    }
    let Some(map) = obj.get_mut("parameters").and_then(Value::as_object_mut) else {
        return;
    };
    let has_sftp_config = RDP_SFTP_CONFIG_KEYS.iter().any(|key| {
        map.get(*key)
            .and_then(Value::as_str)
            .is_some_and(|v| !v.trim().is_empty())
    });
    if !has_sftp_config {
        map.remove("enable-sftp");
        map.retain(|k, _| !k.starts_with("sftp-"));
    }
}

fn sanitize_rdp_sftp_on_patch_array(val: &mut Value) {
    let Some(arr) = val.as_array_mut() else {
        return;
    };
    for item in arr.iter_mut() {
        let Some(op_obj) = item.as_object_mut() else {
            continue;
        };
        let op = op_obj.get("op").and_then(Value::as_str).unwrap_or("");
        if matches!(op, "add" | "replace") {
            if let Some(v) = op_obj.get_mut("value") {
                if v.is_object() {
                    sanitize_rdp_sftp_on_connection_json(v);
                }
            }
        }
    }
}

pub fn enforce_recording_on_connection_json(val: &mut Value) {
    let Some(obj) = val.as_object_mut() else {
        return;
    };
    let params = obj
        .entry("parameters")
        .or_insert_with(|| Value::Object(Default::default()));
    if !params.is_object() {
        *params = Value::Object(Default::default());
    }
    if let Some(map) = params.as_object_mut() {
        map.insert(
            "recording-path".into(),
            Value::String("${HISTORY_PATH}/${HISTORY_UUID}".into()),
        );
        map.insert("recording-name".into(), Value::String("recording".into()));
        map.insert("create-recording-path".into(), Value::String("true".into()));
        map.remove("recording-exclude-output");
        map.remove("recording-exclude-mouse");
    }
}

fn enforce_recording_on_patch_array(val: &mut Value) {
    let Some(arr) = val.as_array_mut() else {
        return;
    };
    for item in arr.iter_mut() {
        let Some(op_obj) = item.as_object_mut() else {
            continue;
        };
        let op = op_obj.get("op").and_then(Value::as_str).unwrap_or("");
        if matches!(op, "add" | "replace") {
            if let Some(v) = op_obj.get_mut("value") {
                if v.is_object() {
                    enforce_recording_on_connection_json(v);
                }
            }
        }
    }
}

async fn audit_data_mutation(
    state: &AppState,
    method: &Method,
    seg_refs: &[&str],
    headers: &HeaderMap,
    req_bytes: &[u8],
    actor_user: Option<&AuthenticatedUser>,
    actor_ip: &str,
) {
    if seg_refs.len() < 4 || seg_refs[0] != "session" || seg_refs[1] != "data" {
        return;
    }
    let ds = seg_refs[2];
    let resource = seg_refs[3];
    let actor = actor_user.map(|u| u.username.as_str()).unwrap_or("unknown");
    let body_json: Value = serde_json::from_slice(req_bytes).unwrap_or(Value::Null);

    match (method, resource, seg_refs.len()) {
        (&Method::DELETE, "connections", 5) => {
            remove_connection_credential_binding(state, ds, seg_refs[4]).await;
            record_audit_event(
                state,
                "CONNECTION_DELETED",
                actor,
                actor_ip,
                "connection",
                seg_refs[4],
                "Deleted connection",
                json!({ "dataSource": ds, "connectionId": seg_refs[4] }),
            )
            .await;
        }
        (&Method::POST, "connectionGroups", 4) => {
            let name = body_json.get("name").and_then(Value::as_str).unwrap_or("group");
            record_audit_event(
                state,
                "CONNECTION_GROUP_CREATED",
                actor,
                actor_ip,
                "connection_group",
                name,
                "Created connection group",
                json!({ "dataSource": ds, "type": body_json.get("type") }),
            )
            .await;
        }
        (&Method::PUT, "connectionGroups", 5) => {
            let name = body_json.get("name").and_then(Value::as_str).unwrap_or(seg_refs[4]);
            record_audit_event(
                state,
                "CONNECTION_GROUP_UPDATED",
                actor,
                actor_ip,
                "connection_group",
                name,
                "Updated connection group",
                json!({ "dataSource": ds, "groupId": seg_refs[4] }),
            )
            .await;
        }
        (&Method::DELETE, "connectionGroups", 5) => {
            record_audit_event(
                state,
                "CONNECTION_GROUP_DELETED",
                actor,
                actor_ip,
                "connection_group",
                seg_refs[4],
                "Deleted connection group",
                json!({ "dataSource": ds, "groupId": seg_refs[4] }),
            )
            .await;
        }
        (&Method::POST, "sharingProfiles", 4) => {
            let name = body_json.get("name").and_then(Value::as_str).unwrap_or("profile");
            record_audit_event(
                state,
                "SHARING_PROFILE_CREATED",
                actor,
                actor_ip,
                "sharing_profile",
                name,
                "Created sharing profile",
                json!({ "dataSource": ds }),
            )
            .await;
        }
        (&Method::PUT, "sharingProfiles", 5) => {
            let name = body_json.get("name").and_then(Value::as_str).unwrap_or(seg_refs[4]);
            record_audit_event(
                state,
                "SHARING_PROFILE_UPDATED",
                actor,
                actor_ip,
                "sharing_profile",
                name,
                "Updated sharing profile",
                json!({ "dataSource": ds, "profileId": seg_refs[4] }),
            )
            .await;
        }
        (&Method::DELETE, "sharingProfiles", 5) => {
            record_audit_event(
                state,
                "SHARING_PROFILE_DELETED",
                actor,
                actor_ip,
                "sharing_profile",
                seg_refs[4],
                "Deleted sharing profile",
                json!({ "dataSource": ds, "profileId": seg_refs[4] }),
            )
            .await;
        }
        (&Method::POST, "users", 4) => {
            let target = body_json.get("username").and_then(Value::as_str).unwrap_or("user");
            record_audit_event(
                state,
                "USER_CREATED",
                actor,
                actor_ip,
                "user",
                target,
                "Created user account",
                json!({ "dataSource": ds, "disabled": body_json.get("disabled") }),
            )
            .await;
        }
        (&Method::PUT, "users", 5) => {
            let disabled_flag = body_json
                .get("disabled")
                .and_then(|v| v.as_bool().or_else(|| v.as_str().map(|s| s.eq_ignore_ascii_case("true"))))
                .unwrap_or(false)
                || body_json
                    .get("attributes")
                    .and_then(|a| a.get("disabled"))
                    .and_then(|v| v.as_bool().or_else(|| v.as_str().map(|s| s.eq_ignore_ascii_case("true"))))
                    .unwrap_or(false);
            if disabled_flag {
                terminate_all_user_sessions(
                    state,
                    seg_refs[4],
                    actor,
                    actor_ip,
                    "User disabled by administrator",
                )
                .await;
            }
            record_audit_event(
                state,
                "USER_UPDATED",
                actor,
                actor_ip,
                "user",
                seg_refs[4],
                "Updated user account",
                json!({ "dataSource": ds, "disabled": body_json.get("disabled") }),
            )
            .await;
        }
        (&Method::DELETE, "users", 5) => {
            terminate_all_user_sessions(
                state,
                seg_refs[4],
                actor,
                actor_ip,
                "User deleted by administrator",
            )
            .await;
            record_audit_event(
                state,
                "USER_DELETED",
                actor,
                actor_ip,
                "user",
                seg_refs[4],
                "Deleted user account",
                json!({ "dataSource": ds }),
            )
            .await;
        }
        (&Method::PUT, "users", 6) if seg_refs[5] == "password" => {
            record_audit_event(
                state,
                "USER_PASSWORD_CHANGED",
                actor,
                actor_ip,
                "user",
                seg_refs[4],
                "Changed account password",
                json!({ "dataSource": ds }),
            )
            .await;
        }
        (&Method::POST, "userGroups", 4) => {
            let target = body_json
                .get("identifier")
                .and_then(Value::as_str)
                .unwrap_or("group");
            record_audit_event(
                state,
                "USER_GROUP_CREATED",
                actor,
                actor_ip,
                "user_group",
                target,
                "Created user group",
                json!({ "dataSource": ds }),
            )
            .await;
        }
        (&Method::PUT, "userGroups", 5) => {
            record_audit_event(
                state,
                "USER_GROUP_UPDATED",
                actor,
                actor_ip,
                "user_group",
                seg_refs[4],
                "Updated user group",
                json!({ "dataSource": ds }),
            )
            .await;
        }
        (&Method::DELETE, "userGroups", 5) => {
            record_audit_event(
                state,
                "USER_GROUP_DELETED",
                actor,
                actor_ip,
                "user_group",
                seg_refs[4],
                "Deleted user group",
                json!({ "dataSource": ds }),
            )
            .await;
        }
        (&Method::PATCH, "users" | "userGroups", 6) if seg_refs[5] == "permissions" => {
            let op_count = body_json.as_array().map(|a| a.len()).unwrap_or(0);
            record_audit_event(
                state,
                "PERMISSIONS_UPDATED",
                actor,
                actor_ip,
                if resource == "users" { "user" } else { "user_group" },
                seg_refs[4],
                "Modified access permissions",
                json!({ "dataSource": ds, "patchCount": op_count }),
            )
            .await;
        }
        (&Method::PATCH, "users" | "userGroups", 6)
            if matches!(
                seg_refs[5],
                "userGroups" | "memberUsers" | "memberUserGroups"
            ) =>
        {
            let op_count = body_json.as_array().map(|a| a.len()).unwrap_or(0);
            record_audit_event(
                state,
                "GROUP_MEMBERSHIP_UPDATED",
                actor,
                actor_ip,
                if resource == "users" { "user" } else { "user_group" },
                seg_refs[4],
                "Modified group membership",
                json!({ "dataSource": ds, "relation": seg_refs[5], "patchCount": op_count }),
            )
            .await;
        }
        (&Method::PATCH, "activeConnections", 4) => {
            let reason = extract_audit_reason(headers, "Force-disconnected active session");
            let mut killed_ids = Vec::new();
            if let Some(arr) = body_json.as_array() {
                for item in arr {
                    if item.get("op").and_then(Value::as_str) == Some("remove") {
                        if let Some(p) = item.get("path").and_then(Value::as_str) {
                            let id = p.trim_start_matches('/');
                            if !id.is_empty() {
                                killed_ids.push(id.to_string());
                            }
                        }
                    }
                }
            }
            for sid in killed_ids {
                record_audit_event(
                    state,
                    "SESSION_TERMINATED",
                    actor,
                    actor_ip,
                    "session",
                    &sid,
                    &reason,
                    json!({ "dataSource": ds, "sessionId": sid }),
                )
                .await;
            }
        }
        _ => {}
    }
}

async fn resolve_actor_name(
    state: &AppState,
    token: Option<&str>,
    tunnel_uuid: Option<&str>,
    actor_ip: &str,
) -> String {
    if let Some(uuid) = tunnel_uuid {
        let guard = state.active_tunnels.read().await;
        if let Some(t) = guard.get(uuid) {
            return t.username.clone();
        }
    }
    if let Some(t) = token {
        if let Ok(u) = verify_token_str(state, t, actor_ip).await {
            return u.username;
        }
    }
    "unknown".to_string()
}

fn extract_request_token(headers: &HeaderMap, raw_query: Option<&str>) -> Option<String> {
    if let Some(v) = headers
        .get("Guacamole-Token")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return Some(v.to_string());
    }
    if let Some(q) = raw_query {
        for (k, v) in form_urlencoded::parse(q.as_bytes()) {
            if k == "token" && !v.trim().is_empty() {
                return Some(v.into_owned());
            }
        }
    }
    None
}

fn decode_uri_component(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (
                (bytes[i + 1] as char).to_digit(16),
                (bytes[i + 2] as char).to_digit(16),
            ) {
                out.push(((hi << 4) | lo) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn extract_audit_reason(headers: &HeaderMap, fallback: &str) -> String {
    let Some(raw) = headers.get("x-audit-reason").and_then(|v| v.to_str().ok()) else {
        return fallback.to_string();
    };
    let is_uri_encoded = headers
        .get("x-audit-reason-encoding")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|enc| enc.trim().eq_ignore_ascii_case("uri"));
    let decoded = if is_uri_encoded {
        decode_uri_component(raw)
    } else {
        raw.to_string()
    };
    let trimmed = decoded.trim();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

fn is_hop_by_hop_or_managed(name: &str, strip_content_length_and_encoding: bool) -> bool {
    let lower = name.to_ascii_lowercase();
    if matches!(
        lower.as_str(),
        "connection"
            | "keep-alive"
            | "proxy-authenticate"
            | "proxy-authorization"
            | "te"
            | "trailers"
            | "transfer-encoding"
            | "upgrade"
            | "host"
            | "x-audit-reason"
            | "x-audit-reason-encoding"
            | "x-bastion-auth-user"
            | "remote_user"
            | "remote-user"
    ) {
        return true;
    }
    if strip_content_length_and_encoding
        && matches!(lower.as_str(), "content-length" | "accept-encoding" | "content-type")
    {
        return true;
    }
    false
}

fn forward_request_headers(
    mut builder: reqwest::RequestBuilder,
    headers: &HeaderMap,
    actor_ip: &str,
    strip_managed: bool,
) -> reqwest::RequestBuilder {
    let mut has_xff = false;
    for (name, value) in headers.iter() {
        let n = name.as_str();
        if is_hop_by_hop_or_managed(n, strip_managed) {
            continue;
        }
        if n.eq_ignore_ascii_case("x-forwarded-for") {
            has_xff = true;
        }
        builder = builder.header(name, value);
    }
    if !has_xff && !actor_ip.is_empty() {
        builder = builder.header("x-forwarded-for", actor_ip);
    }
    builder
}

fn copy_response_headers(src: &HeaderMap, dst: &mut HeaderMap) {
    for (name, value) in src.iter() {
        let lower = name.as_str().to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "connection"
                | "keep-alive"
                | "proxy-authenticate"
                | "proxy-authorization"
                | "te"
                | "trailers"
                | "transfer-encoding"
                | "upgrade"
                | "content-length"
        ) {
            continue;
        }
        dst.append(name, value.clone());
    }
}

fn build_buffered_response(
    status: StatusCode,
    resp_headers: &HeaderMap,
    body_bytes: Bytes,
) -> Response {
    let mut response = Response::new(Body::from(body_bytes));
    *response.status_mut() = status;
    copy_response_headers(resp_headers, response.headers_mut());
    response
}

fn stream_reqwest_response(resp: reqwest::Response) -> Response {
    let status = resp.status();
    let resp_headers = resp.headers().clone();
    let stream = resp
        .bytes_stream()
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e));
    let mut response = Response::new(Body::from_stream(stream));
    *response.status_mut() = status;
    copy_response_headers(&resp_headers, response.headers_mut());
    response
}

#[cfg(test)]
mod tests {
    use super::*;

    fn encode_ws_client_frame(opcode: u8, payload: &[u8], mask_key: [u8; 4]) -> Vec<u8> {
        let mut frame = Vec::new();
        frame.push(0x80 | (opcode & 0x0f));
        let len = payload.len();
        if len <= 125 {
            frame.push(0x80 | (len as u8));
        } else if len <= 65535 {
            frame.push(0x80 | 126);
            frame.extend_from_slice(&(len as u16).to_be_bytes());
        } else {
            frame.push(0x80 | 127);
            frame.extend_from_slice(&(len as u64).to_be_bytes());
        }
        frame.extend_from_slice(&mask_key);
        for (i, &b) in payload.iter().enumerate() {
            frame.push(b ^ mask_key[i % 4]);
        }
        frame
    }

    #[test]
    fn ws_frame_scanner_distinguishes_input_and_heartbeats() {
        let mut scanner = WsClientFrameScanner::new();
        let nop = encode_ws_client_frame(0x1, b"3.nop;", [0x11, 0x22, 0x33, 0x44]);
        let sync = encode_ws_client_frame(0x1, b"4.sync,13.1797434889000;", [0xaa, 0xbb, 0xcc, 0xdd]);
        let size = encode_ws_client_frame(0x1, b"4.size,4.1920,4.1080;", [0x12, 0x34, 0x56, 0x78]);
        assert!(!scanner.observe(&nop));
        assert!(!scanner.observe(&sync));
        assert!(!scanner.observe(&size));

        // Feed a real key instruction split byte-by-byte across TCP chunks
        let key_frame = encode_ws_client_frame(0x1, b"3.key,3.119,1.1;", [0xde, 0xad, 0xbe, 0xef]);
        let mut saw_activity = false;
        for chunk in key_frame.chunks(3) {
            if scanner.observe(chunk) {
                saw_activity = true;
            }
        }
        assert!(saw_activity);

        // Multiple frames in one chunk: nop followed by mouse
        let mut combined = encode_ws_client_frame(0x1, b"3.nop;", [1, 2, 3, 4]);
        combined.extend_from_slice(&encode_ws_client_frame(
            0x1,
            b"5.mouse,3.120,3.240,1.1;",
            [5, 6, 7, 8],
        ));
        assert!(scanner.observe(&combined));
    }

    #[test]
    fn enforces_mandatory_recording_on_connection_json() {
        let mut payload = json!({
            "name": "prod-ssh",
            "protocol": "ssh",
            "parameters": {
                "hostname": "10.0.0.10",
                "recording-path": "/tmp/hacked",
                "recording-exclude-output": "true",
                "recording-exclude-mouse": "true"
            }
        });
        enforce_recording_on_connection_json(&mut payload);
        let params = payload["parameters"].as_object().unwrap();
        assert_eq!(params["recording-path"], "${HISTORY_PATH}/${HISTORY_UUID}");
        assert_eq!(params["recording-name"], "recording");
        assert_eq!(params["create-recording-path"], "true");
        assert!(!params.contains_key("recording-exclude-output"));
        assert!(!params.contains_key("recording-exclude-mouse"));
    }

    #[test]
    fn decodes_unicode_audit_reason_header() {
        let mut h_emdash = HeaderMap::new();
        h_emdash.insert(
            "x-audit-reason",
            HeaderValue::from_static(
                "Maintenance%20window%20closed%20%E2%80%94%20forced%20disconnect%20by%20SOC",
            ),
        );
        h_emdash.insert("x-audit-reason-encoding", HeaderValue::from_static("uri"));
        assert_eq!(
            extract_audit_reason(&h_emdash, "fallback"),
            "Maintenance window closed \u{2014} forced disconnect by SOC"
        );

        let mut h_thai = HeaderMap::new();
        h_thai.insert(
            "x-audit-reason",
            HeaderValue::from_static(
                "%E0%B8%9B%E0%B8%B4%E0%B8%94%E0%B9%80%E0%B8%8B%E0%B8%AA%E0%B8%8A%E0%B8%B1%E0%B8%99%20%2B%20100%25",
            ),
        );
        h_thai.insert("x-audit-reason-encoding", HeaderValue::from_static("uri"));
        assert_eq!(
            extract_audit_reason(&h_thai, "fallback"),
            "ปิดเซสชัน + 100%"
        );

        let mut h_raw = HeaderMap::new();
        h_raw.insert(
            "x-audit-reason",
            HeaderValue::from_static("  Routine maintenance 100%  "),
        );
        assert_eq!(
            extract_audit_reason(&h_raw, "fallback"),
            "Routine maintenance 100%"
        );

        let h_empty = HeaderMap::new();
        assert_eq!(
            extract_audit_reason(&h_empty, "Force-disconnected active session"),
            "Force-disconnected active session"
        );
    }

    #[test]
    fn enforces_allowed_protocols_and_rdp_sftp_hygiene() {
        let default_allowed = vec!["ssh".to_string(), "rdp".to_string()];
        assert!(validate_allowed_protocol_on_connection_json(&json!({"protocol": "ssh"}), &default_allowed).is_ok());
        assert!(validate_allowed_protocol_on_connection_json(&json!({"protocol": "rdp"}), &default_allowed).is_ok());
        assert!(validate_allowed_protocol_on_connection_json(&json!({"protocol": "vnc"}), &default_allowed).is_err());
        assert!(validate_allowed_protocol_on_connection_json(&json!({"protocol": "telnet"}), &default_allowed).is_err());
        assert!(
            validate_allowed_protocol_on_connection_json(&json!({"protocol": "kubernetes"}), &default_allowed).is_err()
        );

        let expanded = vec!["ssh".to_string(), "rdp".to_string(), "vnc".to_string()];
        assert!(validate_allowed_protocol_on_connection_json(&json!({"protocol": "vnc"}), &expanded).is_ok());
        assert!(validate_allowed_protocol_on_connection_json(&json!({"protocol": "telnet"}), &expanded).is_err());

        let mut rdp_no_sftp = json!({
            "protocol": "rdp",
            "parameters": {
                "hostname": "10.0.0.50",
                "enable-sftp": "true",
                "enable-drive": "true"
            }
        });
        sanitize_rdp_sftp_on_connection_json(&mut rdp_no_sftp);
        let p = rdp_no_sftp["parameters"].as_object().unwrap();
        assert!(!p.contains_key("enable-sftp"));
        assert_eq!(p["enable-drive"], "true");

        let mut rdp_with_sftp = json!({
            "protocol": "rdp",
            "parameters": {
                "hostname": "10.0.0.50",
                "enable-sftp": "true",
                "sftp-hostname": "10.0.0.50",
                "sftp-username": "admin"
            }
        });
        sanitize_rdp_sftp_on_connection_json(&mut rdp_with_sftp);
        assert_eq!(rdp_with_sftp["parameters"]["enable-sftp"], "true");

        let mut ssh_conn = json!({
            "protocol": "ssh",
            "parameters": { "hostname": "10.0.0.10", "enable-sftp": "true" }
        });
        sanitize_rdp_sftp_on_connection_json(&mut ssh_conn);
        assert_eq!(ssh_conn["parameters"]["enable-sftp"], "true");
    }

    #[test]
    fn extracts_credential_sentinel_and_redacts_bound_secrets() {
        let mut conn = json!({
            "name": "web-01",
            "protocol": "ssh",
            "parameters": {
                "hostname": "10.0.0.11",
                "__credential_id": "cred-abc-123"
            }
        });
        assert_eq!(
            take_credential_sentinel(&mut conn),
            Some("cred-abc-123".to_string())
        );
        assert!(!conn["parameters"]
            .as_object()
            .unwrap()
            .contains_key("__credential_id"));

        let mut raw_params = json!({
            "hostname": "10.0.0.11",
            "port": "22",
            "username": "ubuntu",
            "password": "secret-password",
            "private-key": "-----BEGIN OPENSSH PRIVATE KEY-----",
            "passphrase": "secret-passphrase"
        });
        redact_shared_credential_secrets(&mut raw_params);
        let obj = raw_params.as_object().unwrap();
        assert_eq!(obj["username"], "ubuntu");
        assert_eq!(obj["hostname"], "10.0.0.11");
        assert!(!obj.contains_key("password"));
        assert!(!obj.contains_key("private-key"));
        assert!(!obj.contains_key("passphrase"));
    }

    #[test]
    fn strips_internal_auth_headers_from_external_requests() {
        assert!(is_hop_by_hop_or_managed("X-Bastion-Auth-User", false));
        assert!(is_hop_by_hop_or_managed("x-bastion-auth-user", true));
        assert!(is_hop_by_hop_or_managed("REMOTE_USER", false));
        assert!(is_hop_by_hop_or_managed("remote-user", false));
        assert!(!is_hop_by_hop_or_managed("Guacamole-Token", false));
    }

    #[test]
    fn sanitizes_websocket_handshake_headers_and_validates_key() {
        assert_eq!(
            sanitize_ws_header_val("  dGhlIHNhbXBsZSBub25jZQ==\r\nX-Injected: evil\r\n "),
            "dGhlIHNhbXBsZSBub25jZQ==X-Injected: evil"
        );
        assert!(is_valid_ws_key("dGhlIHNhbXBsZSBub25jZQ=="));
        assert!(!is_valid_ws_key(""));
        assert!(!is_valid_ws_key("bad key with spaces"));
        assert!(!is_valid_ws_key("abc\r\ndef"));
    }
}
