use std::fmt::Write;

use axum::{
    Json,
    extract::{Query, State},
    http::{HeaderMap, StatusCode, header},
    response::IntoResponse,
};
use chrono::{DateTime, Duration as ChronoDuration, Utc};
use reqwest::Client;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::FromRow;
use tokio::net::UdpSocket;
use uuid::Uuid;

use crate::{
    auth::{
        AuditExportUser, AuditReadUser, AuthUser, extract_client_ip, extract_token_header,
        hash_token,
    },
    error::{ApiError, ApiResult},
    models::{
        AuditEventDto, AuditEventPageDto, AuditVerifyResponse, SessionAccessGrantResponse,
        SessionAccessLogRequest,
    },
    routes::log_sinks,
    state::AppState,
};

#[derive(FromRow)]
struct AuditRow {
    seq: i64,
    id: String,
    event_type: String,
    actor: String,
    actor_ip: String,
    target_type: String,
    target_name: String,
    reason: String,
    detail: Value,
    created_at: DateTime<Utc>,
    prev_hash: String,
    event_hash: String,
}

impl From<AuditRow> for AuditEventDto {
    fn from(r: AuditRow) -> Self {
        Self {
            seq: r.seq,
            id: r.id,
            event_type: r.event_type,
            actor: r.actor,
            actor_ip: r.actor_ip,
            target_type: r.target_type,
            target_name: r.target_name,
            reason: r.reason,
            detail: r.detail,
            created_at: r.created_at.timestamp_millis(),
            prev_hash: r.prev_hash,
            event_hash: r.event_hash,
        }
    }
}

#[derive(FromRow, Clone)]
pub struct VerifyAuditRow {
    pub seq: i64,
    pub id: String,
    pub event_type: String,
    pub actor: String,
    pub actor_ip: String,
    pub target_type: String,
    pub target_name: String,
    pub reason: String,
    pub detail_text: String,
    pub created_ms: i64,
    pub prev_hash: String,
    pub event_hash: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditQueryParams {
    pub search: Option<String>,
    pub event_type: Option<String>,
    pub actor: Option<String>,
    pub from: Option<i64>,
    pub to: Option<i64>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

fn emit_structured_and_siem(state: &AppState, dto: AuditEventDto) {
    tracing::info!(
        target: "bastion_audit",
        seq = dto.seq,
        id = %dto.id,
        event_type = %dto.event_type,
        actor = %dto.actor,
        actor_ip = %dto.actor_ip,
        target_type = %dto.target_type,
        target_name = %dto.target_name,
        event_hash = %dto.event_hash,
        "audit_event"
    );

    // Forward to UI-configured log forwarding / SIEM sinks (webhook & syslog).
    log_sinks::dispatch_to_configured_sinks(state.clone(), dto.clone());

    // Legacy env-var fallback sinks (kept for backwards compatibility).
    let http: Client = state.http.clone();
    let config = state.config.clone();

    if let Some(webhook_url) = config.audit_webhook_url.clone() {
        let client = http.clone();
        let payload = dto.clone();
        tokio::spawn(async move {
            let res = client
                .post(&webhook_url)
                .header("X-Bastion-Event", &payload.event_type)
                .header("X-Bastion-Hash", &payload.event_hash)
                .json(&payload)
                .send()
                .await;
            if let Err(err) = res {
                tracing::warn!(error = %err, "Failed to deliver audit event to webhook");
            }
        });
    }

    if let Some(syslog_addr) = config.audit_syslog_addr.clone() {
        tokio::spawn(async move {
            let ts = DateTime::<Utc>::from_timestamp_millis(dto.created_at)
                .unwrap_or_else(Utc::now)
                .to_rfc3339();
            let sanitize_sd = |s: &str| s.replace(['"', '\\', ']'], "_");
            let msg = format!(
                "<134>1 {} guacamole-bastion custom-api - {} [bastion@0 seq=\"{}\" actor=\"{}\" ip=\"{}\" target=\"{}\" hash=\"{}\"] {}",
                ts,
                sanitize_sd(&dto.event_type),
                dto.seq,
                sanitize_sd(&dto.actor),
                sanitize_sd(&dto.actor_ip),
                sanitize_sd(&dto.target_name),
                dto.event_hash,
                dto.reason.replace(['\r', '\n'], " "),
            );
            if let Ok(sock) = UdpSocket::bind("0.0.0.0:0").await
                && let Err(err) = sock.send_to(msg.as_bytes(), &syslog_addr).await {
                    tracing::warn!(error = %err, "Failed to deliver audit event to syslog");
                }
        });
    }
}

/// Authoritative server-side audit recorder (triggers PostgreSQL SHA-256 chain + SIEM forwarding).
#[allow(clippy::too_many_arguments)]
pub async fn record_audit_event(
    state: &AppState,
    event_type: &str,
    actor: &str,
    actor_ip: &str,
    target_type: &str,
    target_name: &str,
    reason: &str,
    detail: Value,
) {
    let id = format!("aud-{}", Uuid::new_v4());
    let res: Result<AuditRow, sqlx::Error> = sqlx::query_as(
        r#"
        INSERT INTO guac_ui_audit_events (
            id, event_type, actor, actor_ip, target_type, target_name, reason, detail
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING seq, id, event_type, actor, actor_ip, target_type, target_name,
                  reason, detail, created_at, prev_hash, event_hash
        "#,
    )
    .bind(&id)
    .bind(event_type)
    .bind(actor)
    .bind(actor_ip)
    .bind(target_type)
    .bind(target_name)
    .bind(reason)
    .bind(detail)
    .fetch_one(&state.db)
    .await;

    match res {
        Ok(row) => {
            state.metrics.inc_audit_event();
            let dto: AuditEventDto = row.into();
            emit_structured_and_siem(state, dto);
        }
        Err(err) => {
            tracing::warn!(error = %err, event_type, actor, "Failed to persist audit event");
        }
    }
}

struct NormalizedFilters {
    event_type: Option<String>,
    actor: Option<String>,
    search: Option<String>,
    from_ts: Option<DateTime<Utc>>,
    to_ts: Option<DateTime<Utc>>,
}

fn normalize_filters(params: &AuditQueryParams) -> NormalizedFilters {
    NormalizedFilters {
        event_type: params
            .event_type
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_uppercase),
        actor: params
            .actor
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_lowercase),
        search: params
            .search
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| format!("%{}%", s.to_lowercase())),
        from_ts: params.from.and_then(DateTime::<Utc>::from_timestamp_millis),
        to_ts: params.to.and_then(DateTime::<Utc>::from_timestamp_millis),
    }
}

/// GET /custom-api/audit/events (auditor/soc/admin, paginated with date range & total count)
pub async fn list_audit_events(
    State(state): State<AppState>,
    AuditReadUser(_user): AuditReadUser,
    Query(params): Query<AuditQueryParams>,
) -> ApiResult<Json<AuditEventPageDto>> {
    let limit = params.limit.unwrap_or(50).clamp(1, 500);
    let offset = params.offset.unwrap_or(0).max(0);
    let f = normalize_filters(&params);

    let total: i64 = sqlx::query_scalar(
        r#"
        SELECT COUNT(*)
        FROM guac_ui_audit_events
        WHERE ($1::text IS NULL OR event_type = $1)
          AND ($2::text IS NULL OR LOWER(actor) = $2)
          AND ($3::timestamptz IS NULL OR created_at >= $3)
          AND ($4::timestamptz IS NULL OR created_at <= $4)
          AND (
            $5::text IS NULL
            OR LOWER(actor) LIKE $5
            OR LOWER(actor_ip) LIKE $5
            OR LOWER(target_name) LIKE $5
            OR LOWER(reason) LIKE $5
            OR LOWER(event_type) LIKE $5
            OR LOWER(detail::text) LIKE $5
          )
        "#,
    )
    .bind(&f.event_type)
    .bind(&f.actor)
    .bind(f.from_ts)
    .bind(f.to_ts)
    .bind(&f.search)
    .fetch_one(&state.db)
    .await?;

    let rows: Vec<AuditRow> = sqlx::query_as(
        r#"
        SELECT seq, id, event_type, actor, actor_ip, target_type, target_name,
               reason, detail, created_at, prev_hash, event_hash
        FROM guac_ui_audit_events
        WHERE ($1::text IS NULL OR event_type = $1)
          AND ($2::text IS NULL OR LOWER(actor) = $2)
          AND ($3::timestamptz IS NULL OR created_at >= $3)
          AND ($4::timestamptz IS NULL OR created_at <= $4)
          AND (
            $5::text IS NULL
            OR LOWER(actor) LIKE $5
            OR LOWER(actor_ip) LIKE $5
            OR LOWER(target_name) LIKE $5
            OR LOWER(reason) LIKE $5
            OR LOWER(event_type) LIKE $5
            OR LOWER(detail::text) LIKE $5
          )
        ORDER BY seq DESC
        LIMIT $6 OFFSET $7
        "#,
    )
    .bind(&f.event_type)
    .bind(&f.actor)
    .bind(f.from_ts)
    .bind(f.to_ts)
    .bind(&f.search)
    .bind(limit)
    .bind(offset)
    .fetch_all(&state.db)
    .await?;

    Ok(Json(AuditEventPageDto {
        items: rows.into_iter().map(Into::into).collect(),
        total,
        limit,
        offset,
    }))
}

/// Return the first protocol from `protocols` that is not present in `allowed_protocols`.
pub fn find_disallowed_protocol<'a>(
    protocols: &'a [String],
    allowed_protocols: &[String],
) -> Option<&'a str> {
    protocols.iter().map(String::as_str).find(|proto| {
        let p = proto.trim();
        !p.is_empty()
            && !allowed_protocols
                .iter()
                .any(|allowed| allowed.trim().eq_ignore_ascii_case(p))
    })
}

/// POST /custom-api/audit/session-access
/// Records pre-session justification and mints a short-lived server-enforced tunnel grant.
pub async fn log_session_access(
    State(state): State<AppState>,
    headers: HeaderMap,
    AuthUser(user): AuthUser,
    Json(payload): Json<SessionAccessLogRequest>,
) -> ApiResult<(StatusCode, Json<SessionAccessGrantResponse>)> {
    payload.validate()?;

    let raw_token = extract_token_header(&headers)?;
    let token_hash = hash_token(raw_token);
    let actor_ip = extract_client_ip(&headers);

    let policy = state.get_security_policy().await?;
    let mut target_protocols: Vec<String> = Vec::new();
    if let Some(proto) = payload.protocol.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        target_protocols.push(proto.to_ascii_lowercase());
    }
    if payload.data_source.trim() == state.config.connection_data_source {
        if payload.target_type == "c" {
            if let Ok(conn_id) = payload.target_id.trim().parse::<i32>()
                && let Ok(Some(db_proto)) = sqlx::query_scalar::<_, String>(
                    "SELECT LOWER(protocol) FROM guacamole_connection WHERE connection_id = $1",
                )
                .bind(conn_id)
                .fetch_optional(&state.db)
                .await
                {
                    target_protocols.push(db_proto);
                }
        } else if payload.target_type == "g"
            && let Ok(group_id) = payload.target_id.trim().parse::<i32>()
                && let Ok(db_protos) = sqlx::query_scalar::<_, String>(
                    "SELECT DISTINCT LOWER(protocol) FROM guacamole_connection WHERE parent_id = $1",
                )
                .bind(group_id)
                .fetch_all(&state.db)
                .await
                {
                    target_protocols.extend(db_protos);
                }
    }
    if let Some(disallowed) = find_disallowed_protocol(&target_protocols, &policy.allowed_protocols)
    {
        record_audit_event(
            &state,
            "SESSION_ACCESS_DENIED",
            &user.username,
            &actor_ip,
            "connection",
            &format!(
                "{}:{}:{}",
                payload.data_source.trim(),
                payload.target_type,
                payload.target_id.trim()
            ),
            "Blocked access grant: protocol disabled by organization policy",
            json!({
                "protocol": disallowed,
                "dataSource": payload.data_source.trim(),
                "targetType": payload.target_type,
                "targetId": payload.target_id.trim(),
            }),
        )
        .await;
        return Err(ApiError::Forbidden(format!(
            "Protocol '{}' is disabled by organization policy.",
            disallowed.to_ascii_uppercase()
        )));
    }

    let event_id = format!("aud-{}", Uuid::new_v4());
    let grant_id = format!("grt-{}", Uuid::new_v4());
    let expires_at = Utc::now() + ChronoDuration::seconds(120);

    let detail = json!({
        "protocol": payload.protocol,
        "ticketId": payload.ticket_id.as_deref().map(str::trim).filter(|s| !s.is_empty()),
        "dataSource": payload.data_source.trim(),
        "targetType": payload.target_type,
        "targetId": payload.target_id.trim(),
        "grantId": grant_id,
    });

    let mut tx = state.db.begin().await?;

    let row: AuditRow = sqlx::query_as(
        r#"
        INSERT INTO guac_ui_audit_events (
            id, event_type, actor, actor_ip, target_type, target_name, reason, detail
        )
        VALUES ($1, 'SESSION_ACCESS', $2, $3, 'connection', $4, $5, $6)
        RETURNING seq, id, event_type, actor, actor_ip, target_type, target_name,
                  reason, detail, created_at, prev_hash, event_hash
        "#,
    )
    .bind(&event_id)
    .bind(&user.username)
    .bind(&actor_ip)
    .bind(payload.connection_name.trim())
    .bind(payload.reason.trim())
    .bind(detail)
    .fetch_one(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        DELETE FROM guac_ui_access_grants
        WHERE expires_at < NOW() - INTERVAL '10 minutes'
        "#,
    )
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO guac_ui_access_grants (
            grant_id, username, token_hash, data_source, target_type, target_id,
            audit_event_id, use_count, max_uses, expires_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, 0, 3, $8)
        "#,
    )
    .bind(&grant_id)
    .bind(&user.username)
    .bind(&token_hash)
    .bind(payload.data_source.trim())
    .bind(&payload.target_type)
    .bind(payload.target_id.trim())
    .bind(&event_id)
    .bind(expires_at)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    let dto: AuditEventDto = row.into();
    emit_structured_and_siem(&state, dto.clone());

    Ok((
        StatusCode::CREATED,
        Json(SessionAccessGrantResponse {
            event: dto,
            grant_token: grant_id,
            expires_at: expires_at.timestamp_millis(),
        }),
    ))
}

pub fn compute_canonical_sha256(row: &VerifyAuditRow) -> String {
    let canonical = format!(
        "{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}",
        row.seq,
        row.id,
        row.event_type,
        row.actor,
        row.actor_ip,
        row.target_type,
        row.target_name,
        row.reason,
        row.detail_text,
        row.created_ms,
        row.prev_hash
    );
    let digest = Sha256::digest(canonical.as_bytes());
    let mut hex = String::with_capacity(digest.len() * 2);
    for b in digest {
        let _ = write!(&mut hex, "{b:02x}");
    }
    hex
}

/// Incremental SHA-256 hash-chain verifier supporting constant-memory batched scans.
pub struct AuditChainVerifier {
    checked_count: usize,
    last_seq: Option<i64>,
    last_hash: Option<String>,
    broken: Option<(i64, String)>,
}

impl AuditChainVerifier {
    pub fn new() -> Self {
        Self {
            checked_count: 0,
            last_seq: None,
            last_hash: None,
            broken: None,
        }
    }

    /// Feed an ascending batch of rows. Returns `false` immediately if a break is detected.
    pub fn feed(&mut self, rows: &[VerifyAuditRow]) -> bool {
        if self.broken.is_some() {
            return false;
        }
        for row in rows {
            if self.checked_count == 0 {
                if row.seq == 1 && row.prev_hash != "GENESIS" {
                    self.checked_count += 1;
                    self.broken = Some((row.seq, row.id.clone()));
                    return false;
                }
            } else if let (Some(p_seq), Some(p_hash)) = (self.last_seq, self.last_hash.as_ref()) {
                // Require strictly increasing seq and exact cryptographic prev_hash link.
                // Allowing seq > p_seq avoids false-positives on historical PostgreSQL SEQUENCE
                // WAL gaps caused by failovers while still detecting any deleted/modified row.
                if row.seq <= p_seq || &row.prev_hash != p_hash {
                    self.checked_count += 1;
                    self.broken = Some((row.seq, row.id.clone()));
                    return false;
                }
            }

            let expected = compute_canonical_sha256(row);
            if row.event_hash != expected {
                self.checked_count += 1;
                self.broken = Some((row.seq, row.id.clone()));
                return false;
            }

            self.checked_count += 1;
            self.last_seq = Some(row.seq);
            self.last_hash = Some(row.event_hash.clone());
        }
        true
    }

    pub fn finish(self) -> AuditVerifyResponse {
        match self.broken {
            Some((seq, id)) => AuditVerifyResponse {
                valid: false,
                checked_count: self.checked_count,
                head_hash: self.last_hash,
                broken_at_seq: Some(seq),
                broken_event_id: Some(id),
            },
            None => AuditVerifyResponse {
                valid: true,
                checked_count: self.checked_count,
                head_hash: self.last_hash,
                broken_at_seq: None,
                broken_event_id: None,
            },
        }
    }
}

#[cfg(test)]
pub fn verify_chain_rows(rows: &[VerifyAuditRow]) -> AuditVerifyResponse {
    let mut verifier = AuditChainVerifier::new();
    let _ = verifier.feed(rows);
    verifier.finish()
}

/// GET /custom-api/audit/verify (auditor/soc/admin, constant-memory batched cursor scan)
pub async fn verify_audit_chain(
    State(state): State<AppState>,
    AuditReadUser(_user): AuditReadUser,
) -> ApiResult<Json<AuditVerifyResponse>> {
    const BATCH_SIZE: i64 = 5000;
    let mut verifier = AuditChainVerifier::new();
    let mut cursor_seq: i64 = 0;

    loop {
        let rows: Vec<VerifyAuditRow> = sqlx::query_as(
            r#"
            SELECT seq, id, event_type, actor, actor_ip, target_type, target_name, reason,
                   detail::text AS detail_text,
                   ((EXTRACT(EPOCH FROM created_at) * 1000)::bigint) AS created_ms,
                   prev_hash, event_hash
            FROM guac_ui_audit_events
            WHERE seq > $1
            ORDER BY seq ASC
            LIMIT $2
            "#,
        )
        .bind(cursor_seq)
        .bind(BATCH_SIZE)
        .fetch_all(&state.db)
        .await?;

        if rows.is_empty() {
            break;
        }
        let fetched = rows.len() as i64;
        cursor_seq = rows.last().map(|r| r.seq).unwrap_or(cursor_seq);
        if !verifier.feed(&rows) || fetched < BATCH_SIZE {
            break;
        }
    }

    Ok(Json(verifier.finish()))
}

/// Neutralize spreadsheet formula injection (=, +, -, @, TAB, CR) and apply RFC 4180 CSV quoting.
pub fn escape_csv_cell(value: &str) -> String {
    let neutralized = if value
        .trim_start()
        .chars()
        .next()
        .is_some_and(|c| matches!(c, '=' | '+' | '-' | '@' | '\t' | '\r'))
    {
        format!("'{value}")
    } else {
        value.to_string()
    };

    if neutralized.contains([',', '"', '\r', '\n']) {
        format!("\"{}\"", neutralized.replace('"', "\"\""))
    } else {
        neutralized
    }
}

/// GET /custom-api/audit/export.csv (auditor/soc/admin, full filtered CSV with formula-injection protection)
pub async fn export_audit_csv(
    State(state): State<AppState>,
    AuditExportUser(_user): AuditExportUser,
    Query(params): Query<AuditQueryParams>,
) -> ApiResult<impl IntoResponse> {
    let f = normalize_filters(&params);

    let rows: Vec<AuditRow> = sqlx::query_as(
        r#"
        SELECT seq, id, event_type, actor, actor_ip, target_type, target_name,
               reason, detail, created_at, prev_hash, event_hash
        FROM guac_ui_audit_events
        WHERE ($1::text IS NULL OR event_type = $1)
          AND ($2::text IS NULL OR LOWER(actor) = $2)
          AND ($3::timestamptz IS NULL OR created_at >= $3)
          AND ($4::timestamptz IS NULL OR created_at <= $4)
          AND (
            $5::text IS NULL
            OR LOWER(actor) LIKE $5
            OR LOWER(actor_ip) LIKE $5
            OR LOWER(target_name) LIKE $5
            OR LOWER(reason) LIKE $5
            OR LOWER(event_type) LIKE $5
            OR LOWER(detail::text) LIKE $5
          )
        ORDER BY seq DESC
        LIMIT 10000
        "#,
    )
    .bind(&f.event_type)
    .bind(&f.actor)
    .bind(f.from_ts)
    .bind(f.to_ts)
    .bind(&f.search)
    .fetch_all(&state.db)
    .await?;

    let mut out = String::from(
        "Seq,Timestamp,Event Type,Actor,Actor IP,Target Type,Target Name,Ticket ID,Reason,SHA256 Hash\n",
    );
    for r in rows {
        let ticket = r
            .detail
            .get("ticketId")
            .and_then(Value::as_str)
            .unwrap_or("");
        let line = [
            escape_csv_cell(&r.seq.to_string()),
            escape_csv_cell(&r.created_at.to_rfc3339()),
            escape_csv_cell(&r.event_type),
            escape_csv_cell(&r.actor),
            escape_csv_cell(&r.actor_ip),
            escape_csv_cell(&r.target_type),
            escape_csv_cell(&r.target_name),
            escape_csv_cell(ticket),
            escape_csv_cell(&r.reason),
            escape_csv_cell(&r.event_hash),
        ]
        .join(",");
        out.push_str(&line);
        out.push('\n');
    }

    Ok((
        [
            (header::CONTENT_TYPE, "text/csv; charset=utf-8"),
            (
                header::CONTENT_DISPOSITION,
                "attachment; filename=\"bastion-audit-log.csv\"",
            ),
            (header::CACHE_CONTROL, "no-store"),
        ],
        out,
    ))
}

/// Spawn periodic retention pruning respecting the >= 90-day compliance floor.
pub fn spawn_audit_retention_task(state: AppState) {
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(std::time::Duration::from_secs(6 * 3600));
        loop {
            interval.tick().await;
            let retention_days = match state.get_security_policy().await {
                Ok(policy) => policy.audit_retention_days.max(90) as i32,
                Err(_) => state.config.audit_retention_days.max(90) as i32,
            };
            if let Ok(mut tx) = state.db.begin().await {
                let acquired: bool =
                    sqlx::query_scalar("SELECT pg_try_advisory_xact_lock(948271626)")
                        .fetch_one(&mut *tx)
                        .await
                        .unwrap_or(false);
                if !acquired {
                    continue;
                }
                let _ = sqlx::query("SELECT set_config('guac.audit_retention_prune', '1', true)")
                    .execute(&mut *tx)
                    .await;
                let res = sqlx::query(
                    "DELETE FROM guac_ui_audit_events WHERE created_at < NOW() - make_interval(days => $1)",
                )
                .bind(retention_days)
                .execute(&mut *tx)
                .await;
                if let Ok(done) = res {
                    let _ = tx.commit().await;
                    if done.rows_affected() > 0 {
                        tracing::info!(
                            pruned = done.rows_affected(),
                            retention_days,
                            "Pruned expired audit events beyond retention window"
                        );
                    }
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_row(seq: i64, actor: &str, prev_hash: &str) -> VerifyAuditRow {
        let mut row = VerifyAuditRow {
            seq,
            id: format!("aud-{seq}"),
            event_type: "SESSION_ACCESS".into(),
            actor: actor.into(),
            actor_ip: "10.0.0.5".into(),
            target_type: "connection".into(),
            target_name: "prod-ssh".into(),
            reason: "INC-101".into(),
            detail_text: "{\"protocol\":\"ssh\"}".into(),
            created_ms: 1_797_434_889_000 + seq * 1000,
            prev_hash: prev_hash.into(),
            event_hash: String::new(),
        };
        row.event_hash = compute_canonical_sha256(&row);
        row
    }

    #[test]
    fn verifies_valid_and_detects_tampered_chain() {
        let r1 = make_row(1, "alice", "GENESIS");
        let r2 = make_row(2, "bob", &r1.event_hash);
        let ok = verify_chain_rows(&[r1.clone(), r2.clone()]);
        assert!(ok.valid);
        assert_eq!(ok.checked_count, 2);
        assert_eq!(ok.head_hash.as_deref(), Some(r2.event_hash.as_str()));

        // Historical failover sequence gap (1 -> 34) with valid prev_hash must STILL pass
        let r34 = make_row(34, "dave", &r1.event_hash);
        let gapped = verify_chain_rows(&[r1.clone(), r34]);
        assert!(gapped.valid);
        assert_eq!(gapped.checked_count, 2);

        // Tamper actor on r1 without updating hash -> must fail at seq 1
        let mut tampered = r1.clone();
        tampered.actor = "mallory".into();
        let bad = verify_chain_rows(&[tampered, r2.clone()]);
        assert!(!bad.valid);
        assert_eq!(bad.broken_at_seq, Some(1));

        // Deleted middle row (r3 links to deleted r2, not r1) -> must fail at seq 3
        let r3 = make_row(3, "carol", &r2.event_hash);
        let deleted = verify_chain_rows(&[r1.clone(), r3.clone()]);
        assert!(!deleted.valid);
        assert_eq!(deleted.broken_at_seq, Some(3));

        // Duplicate/non-increasing seq -> must fail
        let dup = make_row(1, "eve", &r1.event_hash);
        let bad_seq = verify_chain_rows(&[r1.clone(), dup]);
        assert!(!bad_seq.valid);
        assert_eq!(bad_seq.broken_at_seq, Some(1));

        // Streaming batch verifier produces identical results across chunk boundaries
        let mut batched = AuditChainVerifier::new();
        assert!(batched.feed(std::slice::from_ref(&r1)));
        assert!(batched.feed(std::slice::from_ref(&r2)));
        assert!(batched.feed(std::slice::from_ref(&r3)));
        let res = batched.finish();
        assert!(res.valid);
        assert_eq!(res.checked_count, 3);
        assert_eq!(res.head_hash.as_deref(), Some(r3.event_hash.as_str()));
    }

    #[test]
    fn escapes_csv_formula_injection() {
        assert_eq!(escape_csv_cell("=CMD|' /C calc'!A0"), "'=CMD|' /C calc'!A0");
        assert_eq!(escape_csv_cell("  +1+1"), "'  +1+1");
        assert_eq!(escape_csv_cell("-2+3"), "'-2+3");
        assert_eq!(escape_csv_cell("@SUM(A1:A2)"), "'@SUM(A1:A2)");
        assert_eq!(escape_csv_cell("normal, \"quoted\""), "\"normal, \"\"quoted\"\"\"");
    }

    #[test]
    fn detects_disallowed_protocols_for_single_and_group_targets() {
        let allowed = vec!["ssh".to_string(), "rdp".to_string()];
        assert_eq!(find_disallowed_protocol(&[], &allowed), None);
        assert_eq!(find_disallowed_protocol(&["ssh".into(), "RDP".into()], &allowed), None);
        assert_eq!(find_disallowed_protocol(&["vnc".into()], &allowed), Some("vnc"));
        assert_eq!(
            find_disallowed_protocol(&["ssh".into(), "telnet".into()], &allowed),
            Some("telnet")
        );
    }
}
