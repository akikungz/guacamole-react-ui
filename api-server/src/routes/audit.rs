use axum::{
    Json,
    extract::{Query, State},
    http::StatusCode,
};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{FromRow, PgPool};
use uuid::Uuid;

use crate::{
    auth::{AdminUser, AuthUser},
    error::ApiResult,
    models::{AuditEventDto, CreateAuditEventRequest, SessionAccessLogRequest},
    state::AppState,
};

#[derive(FromRow)]
struct AuditRow {
    id: String,
    event_type: String,
    actor: String,
    target_type: String,
    target_name: String,
    reason: String,
    detail: Value,
    created_at: DateTime<Utc>,
}

impl From<AuditRow> for AuditEventDto {
    fn from(r: AuditRow) -> Self {
        Self {
            id: r.id,
            event_type: r.event_type,
            actor: r.actor,
            target_type: r.target_type,
            target_name: r.target_name,
            reason: r.reason,
            detail: r.detail,
            created_at: r.created_at.timestamp_millis(),
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditQueryParams {
    pub search: Option<String>,
    pub event_type: Option<String>,
    pub limit: Option<i64>,
}

/// Internal best-effort helper used by governance routes (branding, security policy, etc.).
pub async fn record_audit_event(
    db: &PgPool,
    event_type: &str,
    actor: &str,
    target_type: &str,
    target_name: &str,
    reason: &str,
    detail: Value,
) {
    let id = format!("aud-{}", Uuid::new_v4());
    let res = sqlx::query(
        r#"
        INSERT INTO guac_ui_audit_events (id, event_type, actor, target_type, target_name, reason, detail)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        "#,
    )
    .bind(&id)
    .bind(event_type)
    .bind(actor)
    .bind(target_type)
    .bind(target_name)
    .bind(reason)
    .bind(detail)
    .execute(db)
    .await;

    if let Err(err) = res {
        tracing::warn!(error = %err, event_type, actor, "Failed to persist audit event");
    }
}

/// GET /custom-api/audit/events (admin only)
pub async fn list_audit_events(
    State(state): State<AppState>,
    AdminUser(_user): AdminUser,
    Query(params): Query<AuditQueryParams>,
) -> ApiResult<Json<Vec<AuditEventDto>>> {
    let limit = params.limit.unwrap_or(200).clamp(1, 500);
    let search = params
        .search
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| format!("%{}%", s.to_lowercase()));
    let event_type = params
        .event_type
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_uppercase);

    let rows: Vec<AuditRow> = sqlx::query_as(
        r#"
        SELECT id, event_type, actor, target_type, target_name, reason, detail, created_at
        FROM guac_ui_audit_events
        WHERE ($1::text IS NULL OR event_type = $1)
          AND (
            $2::text IS NULL
            OR LOWER(actor) LIKE $2
            OR LOWER(target_name) LIKE $2
            OR LOWER(reason) LIKE $2
            OR LOWER(event_type) LIKE $2
          )
        ORDER BY created_at DESC
        LIMIT $3
        "#,
    )
    .bind(event_type)
    .bind(search)
    .bind(limit)
    .fetch_all(&state.db)
    .await?;

    Ok(Json(rows.into_iter().map(Into::into).collect()))
}

/// POST /custom-api/audit/session-access (authenticated user logs access reason / ticket before connecting)
pub async fn log_session_access(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(payload): Json<SessionAccessLogRequest>,
) -> ApiResult<(StatusCode, Json<AuditEventDto>)> {
    payload.validate()?;

    let id = format!("aud-{}", Uuid::new_v4());
    let detail = json!({
        "protocol": payload.protocol,
        "ticketId": payload.ticket_id.as_deref().map(str::trim).filter(|s| !s.is_empty()),
        "dataSource": user.data_source,
    });

    let row: AuditRow = sqlx::query_as(
        r#"
        INSERT INTO guac_ui_audit_events (
            id, event_type, actor, target_type, target_name, reason, detail
        )
        VALUES ($1, 'SESSION_ACCESS', $2, 'connection', $3, $4, $5)
        RETURNING id, event_type, actor, target_type, target_name, reason, detail, created_at
        "#,
    )
    .bind(&id)
    .bind(&user.username)
    .bind(payload.connection_name.trim())
    .bind(payload.reason.trim())
    .bind(detail)
    .fetch_one(&state.db)
    .await?;

    tracing::info!(
        user = %user.username,
        connection = %row.target_name,
        "Recorded session access justification"
    );
    Ok((StatusCode::CREATED, Json(row.into())))
}

/// POST /custom-api/audit/events (admin logs governance actions such as force-terminating a session)
pub async fn create_admin_audit_event(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    Json(payload): Json<CreateAuditEventRequest>,
) -> ApiResult<(StatusCode, Json<AuditEventDto>)> {
    payload.validate()?;

    let id = format!("aud-{}", Uuid::new_v4());
    let row: AuditRow = sqlx::query_as(
        r#"
        INSERT INTO guac_ui_audit_events (
            id, event_type, actor, target_type, target_name, reason, detail
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING id, event_type, actor, target_type, target_name, reason, detail, created_at
        "#,
    )
    .bind(&id)
    .bind(payload.event_type.trim().to_uppercase())
    .bind(&user.username)
    .bind(payload.target_type.trim())
    .bind(payload.target_name.trim())
    .bind(payload.reason.trim())
    .bind(payload.detail.unwrap_or_else(|| json!({})))
    .fetch_one(&state.db)
    .await?;

    Ok((StatusCode::CREATED, Json(row.into())))
}
