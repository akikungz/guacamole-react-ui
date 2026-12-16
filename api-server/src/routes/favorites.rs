use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use chrono::{DateTime, Utc};
use sqlx::FromRow;

use crate::{
    auth::AuthUser,
    error::ApiResult,
    models::{ClientIdentifierDto, FavoriteConnectionDto, UpsertFavoriteRequest},
    state::AppState,
};

#[derive(FromRow)]
struct FavoriteRow {
    connection_key: String,
    data_source: String,
    target_type: String,
    target_id: String,
    name: String,
    protocol: Option<String>,
    created_at: DateTime<Utc>,
}

impl From<FavoriteRow> for FavoriteConnectionDto {
    fn from(r: FavoriteRow) -> Self {
        Self {
            key: r.connection_key,
            identifier: ClientIdentifierDto {
                id: r.target_id,
                target_type: r.target_type,
                data_source: r.data_source,
            },
            name: r.name,
            protocol: r.protocol,
            created_at: r.created_at.timestamp_millis(),
        }
    }
}

/// GET /custom-api/favorites
pub async fn list_favorites(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
) -> ApiResult<Json<Vec<FavoriteConnectionDto>>> {
    let rows: Vec<FavoriteRow> = sqlx::query_as(
        r#"
        SELECT connection_key, data_source, target_type, target_id, name, protocol, created_at
        FROM guac_ui_favorites
        WHERE username = $1
        ORDER BY created_at DESC
        LIMIT 50
        "#,
    )
    .bind(&user.username)
    .fetch_all(&state.db)
    .await?;

    Ok(Json(rows.into_iter().map(Into::into).collect()))
}

/// PUT /custom-api/favorites
pub async fn upsert_favorite(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(payload): Json<UpsertFavoriteRequest>,
) -> ApiResult<Json<FavoriteConnectionDto>> {
    payload.validate()?;

    let key = format!(
        "{}/{}/{}",
        payload.identifier.data_source, payload.identifier.target_type, payload.identifier.id
    );

    let row: FavoriteRow = sqlx::query_as(
        r#"
        INSERT INTO guac_ui_favorites (
            username, connection_key, data_source, target_type, target_id, name, protocol, created_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
        ON CONFLICT (username, connection_key) DO UPDATE SET
            name     = EXCLUDED.name,
            protocol = COALESCE(EXCLUDED.protocol, guac_ui_favorites.protocol)
        RETURNING connection_key, data_source, target_type, target_id, name, protocol, created_at
        "#,
    )
    .bind(&user.username)
    .bind(&key)
    .bind(&payload.identifier.data_source)
    .bind(&payload.identifier.target_type)
    .bind(&payload.identifier.id)
    .bind(payload.name.trim())
    .bind(&payload.protocol)
    .fetch_one(&state.db)
    .await?;

    Ok(Json(row.into()))
}

/// DELETE /custom-api/favorites/{*key}
pub async fn delete_favorite(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(key): Path<String>,
) -> ApiResult<StatusCode> {
    sqlx::query("DELETE FROM guac_ui_favorites WHERE username = $1 AND connection_key = $2")
        .bind(&user.username)
        .bind(&key)
        .execute(&state.db)
        .await?;

    Ok(StatusCode::NO_CONTENT)
}
