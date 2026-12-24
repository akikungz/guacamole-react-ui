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
    models::{ClientIdentifierDto, RecentConnectionDto, UpsertRecentRequest},
    state::AppState,
};

#[derive(FromRow)]
struct RecentRow {
    connection_key: String,
    data_source: String,
    target_type: String,
    target_id: String,
    name: String,
    protocol: Option<String>,
    thumbnail: Option<String>,
    last_used: DateTime<Utc>,
}

impl From<RecentRow> for RecentConnectionDto {
    fn from(r: RecentRow) -> Self {
        Self {
            key: r.connection_key,
            identifier: ClientIdentifierDto {
                id: r.target_id,
                target_type: r.target_type,
                data_source: r.data_source,
            },
            name: r.name,
            protocol: r.protocol,
            last_used: r.last_used.timestamp_millis(),
            thumbnail: r.thumbnail,
        }
    }
}

/// GET /custom-api/recent (up to 20 most recent connections for the authenticated user)
pub async fn list_recent(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
) -> ApiResult<Json<Vec<RecentConnectionDto>>> {
    let rows: Vec<RecentRow> = sqlx::query_as(
        r#"
        SELECT connection_key, data_source, target_type, target_id,
               name, protocol, thumbnail, last_used
        FROM guac_ui_recent_connections
        WHERE username = $1
        ORDER BY last_used DESC
        LIMIT 20
        "#,
    )
    .bind(&user.username)
    .fetch_all(&state.db)
    .await?;

    Ok(Json(rows.into_iter().map(Into::into).collect()))
}

/// PUT /custom-api/recent (record or refresh a recent connection + thumbnail, pruning beyond 20)
pub async fn upsert_recent(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(payload): Json<UpsertRecentRequest>,
) -> ApiResult<Json<RecentConnectionDto>> {
    payload.validate()?;

    let key = format!(
        "{}/{}/{}",
        payload.identifier.data_source, payload.identifier.target_type, payload.identifier.id
    );

    let row: RecentRow = sqlx::query_as(
        r#"
        INSERT INTO guac_ui_recent_connections (
            username, connection_key, data_source, target_type, target_id,
            name, protocol, thumbnail, last_used
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
        ON CONFLICT (username, connection_key) DO UPDATE SET
            name      = EXCLUDED.name,
            protocol  = COALESCE(EXCLUDED.protocol, guac_ui_recent_connections.protocol),
            thumbnail = COALESCE(EXCLUDED.thumbnail, guac_ui_recent_connections.thumbnail),
            last_used = NOW()
        RETURNING connection_key, data_source, target_type, target_id,
                  name, protocol, thumbnail, last_used
        "#,
    )
    .bind(&user.username)
    .bind(&key)
    .bind(&payload.identifier.data_source)
    .bind(&payload.identifier.target_type)
    .bind(&payload.identifier.id)
    .bind(payload.name.trim())
    .bind(&payload.protocol)
    .bind(&payload.thumbnail)
    .fetch_one(&state.db)
    .await?;

    // Keep at most 20 recent connections per user.
    sqlx::query(
        r#"
        DELETE FROM guac_ui_recent_connections
        WHERE username = $1
          AND connection_key NOT IN (
              SELECT connection_key
              FROM guac_ui_recent_connections
              WHERE username = $1
              ORDER BY last_used DESC
              LIMIT 20
          )
        "#,
    )
    .bind(&user.username)
    .execute(&state.db)
    .await?;

    Ok(Json(row.into()))
}

/// DELETE /custom-api/recent/{key}
pub async fn delete_recent(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(key): Path<String>,
) -> ApiResult<StatusCode> {
    sqlx::query(
        "DELETE FROM guac_ui_recent_connections WHERE username = $1 AND connection_key = $2",
    )
    .bind(&user.username)
    .bind(&key)
    .execute(&state.db)
    .await?;

    Ok(StatusCode::NO_CONTENT)
}
