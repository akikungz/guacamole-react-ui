use axum::{Json, extract::State, http::HeaderMap};
use chrono::{DateTime, Utc};
use serde_json::json;
use sqlx::FromRow;

use crate::{
    auth::{AdminUser, AuthUser, extract_client_ip},
    error::ApiResult,
    models::{SecurityPolicyResponse, UpdateSecurityPolicyRequest},
    routes::audit::record_audit_event,
    state::AppState,
};

#[derive(FromRow)]
struct SecurityPolicyRow {
    watermark_enabled: bool,
    watermark_text: String,
    watermark_subtext: String,
    watermark_opacity: i16,
    watermark_density: String,
    watermark_angle: i16,
    watermark_font_size: String,
    show_recording_indicator: bool,
    enforce_recording: bool,
    idle_timeout_minutes: i16,
    require_access_reason: bool,
    recording_retention_days: i16,
    updated_by: Option<String>,
    updated_at: DateTime<Utc>,
}

impl From<SecurityPolicyRow> for SecurityPolicyResponse {
    fn from(r: SecurityPolicyRow) -> Self {
        Self {
            watermark_enabled: r.watermark_enabled,
            watermark_text: r.watermark_text,
            watermark_subtext: r.watermark_subtext,
            watermark_opacity: r.watermark_opacity,
            watermark_density: r.watermark_density,
            watermark_angle: r.watermark_angle,
            watermark_font_size: r.watermark_font_size,
            show_recording_indicator: r.show_recording_indicator,
            enforce_recording: r.enforce_recording,
            idle_timeout_minutes: r.idle_timeout_minutes,
            require_access_reason: r.require_access_reason,
            recording_retention_days: r.recording_retention_days,
            updated_by: r.updated_by,
            updated_at: r.updated_at,
        }
    }
}

/// GET /custom-api/security-policy (any authenticated user — needed by the client session view)
pub async fn get_security_policy(
    State(state): State<AppState>,
    AuthUser(_user): AuthUser,
) -> ApiResult<Json<SecurityPolicyResponse>> {
    let row: Option<SecurityPolicyRow> = sqlx::query_as(
        r#"
        SELECT watermark_enabled, watermark_text, watermark_subtext, watermark_opacity,
               watermark_density, watermark_angle, watermark_font_size,
               show_recording_indicator, enforce_recording,
               idle_timeout_minutes, require_access_reason, recording_retention_days,
               updated_by, updated_at
        FROM guac_ui_security_policy
        WHERE id = 1
        "#,
    )
    .fetch_optional(&state.db)
    .await?;

    let row = match row {
        Some(r) => r,
        None => {
            sqlx::query_as(
                r#"
                INSERT INTO guac_ui_security_policy (id) VALUES (1)
                ON CONFLICT (id) DO UPDATE SET id = 1
                RETURNING watermark_enabled, watermark_text, watermark_subtext, watermark_opacity,
                          watermark_density, watermark_angle, watermark_font_size,
                          show_recording_indicator, enforce_recording,
                          idle_timeout_minutes, require_access_reason, recording_retention_days,
                          updated_by, updated_at
                "#,
            )
            .fetch_one(&state.db)
            .await?
        }
    };

    Ok(Json(row.into()))
}

/// PUT /custom-api/security-policy (admin only)
pub async fn update_security_policy(
    State(state): State<AppState>,
    headers: HeaderMap,
    AdminUser(user): AdminUser,
    Json(payload): Json<UpdateSecurityPolicyRequest>,
) -> ApiResult<Json<SecurityPolicyResponse>> {
    payload.validate()?;

    let row: SecurityPolicyRow = sqlx::query_as(
        r#"
        INSERT INTO guac_ui_security_policy (
            id, watermark_enabled, watermark_text, watermark_subtext, watermark_opacity,
            watermark_density, watermark_angle, watermark_font_size,
            show_recording_indicator, enforce_recording,
            idle_timeout_minutes, require_access_reason, recording_retention_days,
            updated_by, updated_at
        )
        VALUES (1, $1, $2, $3, $4, $5, $6, $7, $8, TRUE, $9, $10, $11, $12, NOW())
        ON CONFLICT (id) DO UPDATE SET
            watermark_enabled        = EXCLUDED.watermark_enabled,
            watermark_text           = EXCLUDED.watermark_text,
            watermark_subtext        = EXCLUDED.watermark_subtext,
            watermark_opacity        = EXCLUDED.watermark_opacity,
            watermark_density        = EXCLUDED.watermark_density,
            watermark_angle          = EXCLUDED.watermark_angle,
            watermark_font_size      = EXCLUDED.watermark_font_size,
            show_recording_indicator = EXCLUDED.show_recording_indicator,
            enforce_recording        = TRUE,
            idle_timeout_minutes     = EXCLUDED.idle_timeout_minutes,
            require_access_reason    = EXCLUDED.require_access_reason,
            recording_retention_days = EXCLUDED.recording_retention_days,
            updated_by               = EXCLUDED.updated_by,
            updated_at               = NOW()
        RETURNING watermark_enabled, watermark_text, watermark_subtext, watermark_opacity,
                  watermark_density, watermark_angle, watermark_font_size,
                  show_recording_indicator, enforce_recording,
                  idle_timeout_minutes, require_access_reason, recording_retention_days,
                  updated_by, updated_at
        "#,
    )
    .bind(payload.watermark_enabled)
    .bind(payload.watermark_text.trim())
    .bind(payload.watermark_subtext.trim())
    .bind(payload.watermark_opacity)
    .bind(&payload.watermark_density)
    .bind(payload.watermark_angle)
    .bind(&payload.watermark_font_size)
    .bind(payload.show_recording_indicator)
    .bind(payload.idle_timeout_minutes)
    .bind(payload.require_access_reason)
    .bind(payload.recording_retention_days)
    .bind(&user.username)
    .fetch_one(&state.db)
    .await?;

    state.invalidate_policy_cache().await;

    let actor_ip = extract_client_ip(&headers);
    record_audit_event(
        &state,
        "POLICY_UPDATED",
        &user.username,
        &actor_ip,
        "security_policy",
        "Organization Security Policy",
        "Updated watermark, idle timeout, and session compliance settings",
        json!({
            "watermarkEnabled": row.watermark_enabled,
            "idleTimeoutMinutes": row.idle_timeout_minutes,
            "requireAccessReason": row.require_access_reason,
            "recordingRetentionDays": row.recording_retention_days
        }),
    )
    .await;

    tracing::info!(
        user = %user.username,
        watermark_enabled = row.watermark_enabled,
        idle_timeout_minutes = row.idle_timeout_minutes,
        "Updated organization security policy"
    );
    Ok(Json(row.into()))
}

/// DELETE /custom-api/security-policy (admin only — reset to defaults)
pub async fn reset_security_policy(
    State(state): State<AppState>,
    headers: HeaderMap,
    AdminUser(user): AdminUser,
) -> ApiResult<Json<SecurityPolicyResponse>> {
    let row: SecurityPolicyRow = sqlx::query_as(
        r#"
        INSERT INTO guac_ui_security_policy (id, updated_by, updated_at)
        VALUES (1, $1, NOW())
        ON CONFLICT (id) DO UPDATE SET
            watermark_enabled        = TRUE,
            watermark_text           = '{username} · {connection} · {timestamp}',
            watermark_subtext        = 'CONFIDENTIAL',
            watermark_opacity        = 14,
            watermark_density        = 'medium',
            watermark_angle          = -28,
            watermark_font_size      = 'md',
            show_recording_indicator = TRUE,
            enforce_recording        = TRUE,
            idle_timeout_minutes     = 30,
            require_access_reason    = FALSE,
            recording_retention_days = 90,
            updated_by               = $1,
            updated_at               = NOW()
        RETURNING watermark_enabled, watermark_text, watermark_subtext, watermark_opacity,
                  watermark_density, watermark_angle, watermark_font_size,
                  show_recording_indicator, enforce_recording,
                  idle_timeout_minutes, require_access_reason, recording_retention_days,
                  updated_by, updated_at
        "#,
    )
    .bind(&user.username)
    .fetch_one(&state.db)
    .await?;

    state.invalidate_policy_cache().await;

    let actor_ip = extract_client_ip(&headers);
    record_audit_event(
        &state,
        "POLICY_RESET",
        &user.username,
        &actor_ip,
        "security_policy",
        "Organization Security Policy",
        "Reset security & watermark policy to defaults",
        json!({}),
    )
    .await;

    tracing::info!(user = %user.username, "Reset organization security policy to defaults");
    Ok(Json(row.into()))
}
