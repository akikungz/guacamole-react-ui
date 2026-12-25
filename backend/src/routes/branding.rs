use axum::{Json, extract::State, http::HeaderMap};
use chrono::{DateTime, Utc};
use sqlx::FromRow;

use crate::{
    auth::{BrandingManageUser, extract_client_ip},
    error::ApiResult,
    models::{BrandingResponse, UpdateBrandingRequest},
    routes::audit::record_audit_event,
    state::AppState,
};

#[derive(FromRow)]
struct BrandingRow {
    app_name: String,
    tagline: String,
    login_message: String,
    footer_text: String,
    logo_url: String,
    accent_color: String,
    theme_mode: String,
    surface_tint: String,
    updated_by: Option<String>,
    updated_at: DateTime<Utc>,
}

impl From<BrandingRow> for BrandingResponse {
    fn from(r: BrandingRow) -> Self {
        Self {
            app_name: r.app_name,
            tagline: r.tagline,
            login_message: r.login_message,
            footer_text: r.footer_text,
            logo_url: r.logo_url,
            accent_color: r.accent_color,
            theme_mode: r.theme_mode,
            surface_tint: r.surface_tint,
            updated_by: r.updated_by,
            updated_at: r.updated_at,
        }
    }
}

/// GET /custom-api/branding (public — used by the login screen before auth)
pub async fn get_branding(State(state): State<AppState>) -> ApiResult<Json<BrandingResponse>> {
    let row: Option<BrandingRow> = sqlx::query_as(
        r#"
        SELECT app_name, tagline, login_message, footer_text, logo_url,
               accent_color, theme_mode, surface_tint, updated_by, updated_at
        FROM guac_ui_branding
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
                INSERT INTO guac_ui_branding (id) VALUES (1)
                ON CONFLICT (id) DO UPDATE SET id = 1
                RETURNING app_name, tagline, login_message, footer_text, logo_url,
                          accent_color, theme_mode, surface_tint, updated_by, updated_at
                "#,
            )
            .fetch_one(&state.db)
            .await?
        }
    };

    Ok(Json(row.into()))
}

/// PUT /custom-api/branding (admin only)
pub async fn update_branding(
    State(state): State<AppState>,
    headers: HeaderMap,
    BrandingManageUser(user): BrandingManageUser,
    Json(payload): Json<UpdateBrandingRequest>,
) -> ApiResult<Json<BrandingResponse>> {
    payload.validate()?;

    let row: BrandingRow = sqlx::query_as(
        r#"
        INSERT INTO guac_ui_branding (
            id, app_name, tagline, login_message, footer_text, logo_url,
            accent_color, theme_mode, surface_tint, updated_by, updated_at
        )
        VALUES (1, $1, $2, $3, $4, $5, $6, $7, $8, $9, NOW())
        ON CONFLICT (id) DO UPDATE SET
            app_name      = EXCLUDED.app_name,
            tagline       = EXCLUDED.tagline,
            login_message = EXCLUDED.login_message,
            footer_text   = EXCLUDED.footer_text,
            logo_url      = EXCLUDED.logo_url,
            accent_color  = EXCLUDED.accent_color,
            theme_mode    = EXCLUDED.theme_mode,
            surface_tint  = EXCLUDED.surface_tint,
            updated_by    = EXCLUDED.updated_by,
            updated_at    = NOW()
        RETURNING app_name, tagline, login_message, footer_text, logo_url,
                  accent_color, theme_mode, surface_tint, updated_by, updated_at
        "#,
    )
    .bind(payload.app_name.trim())
    .bind(payload.tagline.trim())
    .bind(payload.login_message.trim())
    .bind(payload.footer_text.trim())
    .bind(payload.logo_url.trim())
    .bind(payload.accent_color.to_lowercase())
    .bind(&payload.theme_mode)
    .bind(&payload.surface_tint)
    .bind(&user.username)
    .fetch_one(&state.db)
    .await?;

    let actor_ip = extract_client_ip(&headers);
    record_audit_event(
        &state,
        "BRANDING_UPDATED",
        &user.username,
        &actor_ip,
        "branding",
        &row.app_name,
        "Updated organization branding & theme",
        serde_json::json!({ "themeMode": row.theme_mode, "accentColor": row.accent_color }),
    )
    .await;

    tracing::info!(user = %user.username, app_name = %row.app_name, "Updated organization branding");
    Ok(Json(row.into()))
}

/// DELETE /custom-api/branding (admin only — resets row to default Guacamole theme)
pub async fn reset_branding(
    State(state): State<AppState>,
    headers: HeaderMap,
    BrandingManageUser(user): BrandingManageUser,
) -> ApiResult<Json<BrandingResponse>> {
    let row: BrandingRow = sqlx::query_as(
        r#"
        INSERT INTO guac_ui_branding (id, updated_by, updated_at)
        VALUES (1, $1, NOW())
        ON CONFLICT (id) DO UPDATE SET
            app_name      = 'Guacamole',
            tagline       = 'Enterprise Remote Access Gateway',
            login_message = '',
            footer_text   = '',
            logo_url      = '',
            accent_color  = '#3b82f6',
            theme_mode    = 'dark',
            surface_tint  = 'neutral',
            updated_by    = $1,
            updated_at    = NOW()
        RETURNING app_name, tagline, login_message, footer_text, logo_url,
                  accent_color, theme_mode, surface_tint, updated_by, updated_at
        "#,
    )
    .bind(&user.username)
    .fetch_one(&state.db)
    .await?;

    let actor_ip = extract_client_ip(&headers);
    record_audit_event(
        &state,
        "BRANDING_RESET",
        &user.username,
        &actor_ip,
        "branding",
        &row.app_name,
        "Reset organization branding to defaults",
        serde_json::json!({}),
    )
    .await;

    tracing::info!(user = %user.username, "Reset organization branding to defaults");
    Ok(Json(row.into()))
}
