use axum::{Json, extract::State};
use sqlx::FromRow;

use crate::{
    auth::AuthUser,
    error::ApiResult,
    models::PreferencesPayload,
    state::AppState,
};

#[derive(FromRow)]
struct PreferencesRow {
    language: String,
    timezone: String,
    show_recent_connections: bool,
    number_of_recent_connections: i16,
    touch_mode: String,
    input_method: String,
    osk_layout: String,
}

impl From<PreferencesRow> for PreferencesPayload {
    fn from(r: PreferencesRow) -> Self {
        Self {
            language: r.language,
            timezone: r.timezone,
            show_recent_connections: r.show_recent_connections,
            number_of_recent_connections: r.number_of_recent_connections,
            touch_mode: r.touch_mode,
            input_method: r.input_method,
            osk_layout: r.osk_layout,
        }
    }
}

/// GET /custom-api/preferences (per authenticated user)
pub async fn get_preferences(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
) -> ApiResult<Json<Option<PreferencesPayload>>> {
    let row: Option<PreferencesRow> = sqlx::query_as(
        r#"
        SELECT language, timezone, show_recent_connections, number_of_recent_connections,
               touch_mode, input_method, osk_layout
        FROM guac_ui_user_preferences
        WHERE username = $1
        "#,
    )
    .bind(&user.username)
    .fetch_optional(&state.db)
    .await?;

    Ok(Json(row.map(Into::into)))
}

/// PUT /custom-api/preferences (per authenticated user)
pub async fn update_preferences(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(payload): Json<PreferencesPayload>,
) -> ApiResult<Json<PreferencesPayload>> {
    payload.validate()?;

    let row: PreferencesRow = sqlx::query_as(
        r#"
        INSERT INTO guac_ui_user_preferences (
            username, language, timezone, show_recent_connections,
            number_of_recent_connections, touch_mode, input_method, osk_layout, updated_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
        ON CONFLICT (username) DO UPDATE SET
            language                     = EXCLUDED.language,
            timezone                     = EXCLUDED.timezone,
            show_recent_connections      = EXCLUDED.show_recent_connections,
            number_of_recent_connections = EXCLUDED.number_of_recent_connections,
            touch_mode                   = EXCLUDED.touch_mode,
            input_method                 = EXCLUDED.input_method,
            osk_layout                   = EXCLUDED.osk_layout,
            updated_at                   = NOW()
        RETURNING language, timezone, show_recent_connections, number_of_recent_connections,
                  touch_mode, input_method, osk_layout
        "#,
    )
    .bind(&user.username)
    .bind(&payload.language)
    .bind(&payload.timezone)
    .bind(payload.show_recent_connections)
    .bind(payload.number_of_recent_connections)
    .bind(&payload.touch_mode)
    .bind(&payload.input_method)
    .bind(&payload.osk_layout)
    .fetch_one(&state.db)
    .await?;

    Ok(Json(row.into()))
}
