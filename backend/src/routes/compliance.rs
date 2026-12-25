use std::{
    collections::HashMap,
    path::{Component, Path as FsPath, PathBuf},
};

use axum::{
    Json,
    body::Body,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::FromRow;
use tokio::fs::File;
use tokio_util::io::ReaderStream;

use crate::{
    auth::{
        HistoryReadUser, RecordingsPlayUser, SessionsTerminateUser, SessionsViewUser,
        extract_client_ip,
    },
    cluster::{list_cluster_active_tunnels, request_kill_tunnel},
    error::{ApiError, ApiResult},
    routes::audit::record_audit_event,
    state::{AppState, now_epoch_ms},
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryQueryParams {
    #[serde(default)]
    pub search: String,
    #[serde(default)]
    pub order: String,
    pub limit: Option<i64>,
}

#[derive(FromRow)]
struct HistoryRow {
    history_id: i32,
    username: String,
    remote_host: Option<String>,
    connection_id: Option<i32>,
    connection_name: String,
    sharing_profile_id: Option<i32>,
    sharing_profile_name: Option<String>,
    start_date: DateTime<Utc>,
    end_date: Option<DateTime<Utc>>,
}

/// Record `(data_source, history_id, uuid, log_name)` entries seen on admin history responses
/// so read-only Auditors can stream session recordings without needing connection `READ` grants.
pub async fn index_history_recordings_from_json(state: &AppState, data_source: &str, body: &[u8]) {
    let Ok(Value::Array(items)) = serde_json::from_slice::<Value>(body) else {
        return;
    };
    for item in items.iter().take(500) {
        let Some(history_id) = item.get("identifier").and_then(Value::as_str) else {
            continue;
        };
        let Some(uuid) = item.get("uuid").and_then(Value::as_str) else {
            continue;
        };
        let Some(logs) = item.get("logs").and_then(Value::as_object) else {
            continue;
        };
        if history_id.trim().is_empty() || uuid.trim().is_empty() {
            continue;
        }
        for (log_name, meta) in logs {
            let is_rec = meta.get("type").and_then(Value::as_str)
                == Some("GUACAMOLE_SESSION_RECORDING");
            if !is_rec || !is_safe_log_segment(log_name) {
                continue;
            }
            let _ = sqlx::query(
                r#"
                INSERT INTO guac_ui_history_recordings (data_source, history_id, uuid, log_name, updated_at)
                VALUES ($1, $2, $3, $4, NOW())
                ON CONFLICT (data_source, history_id, log_name)
                DO UPDATE SET uuid = EXCLUDED.uuid, updated_at = NOW()
                "#,
            )
            .bind(data_source)
            .bind(history_id.trim())
            .bind(uuid.trim())
            .bind(log_name)
            .execute(&state.db)
            .await;
        }
    }
}

pub fn is_safe_log_segment(name: &str) -> bool {
    if name.is_empty() || name.len() > 128 {
        return false;
    }
    let p = FsPath::new(name);
    let mut comps = p.components();
    matches!(comps.next(), Some(Component::Normal(_))) && comps.next().is_none()
}

pub fn is_safe_uuid_dir(val: &str) -> bool {
    if val.len() != 36 {
        return false;
    }
    val.chars()
        .enumerate()
        .all(|(i, c)| match i {
            8 | 13 | 18 | 23 => c == '-',
            _ => c.is_ascii_hexdigit(),
        })
}

fn resolve_recording_file(base_dir: &str, uuid: &str, log_name: &str) -> Option<PathBuf> {
    if !is_safe_uuid_dir(uuid) || !is_safe_log_segment(log_name) {
        return None;
    }
    let base = FsPath::new(base_dir).canonicalize().ok()?;
    let dir = base.join(uuid);
    // Guacamole 1.6.0 keys `logs` entries by a generated UUID while the file on disk
    // written by our mandatory recording policy is named `recording`.
    for candidate_name in [log_name, "recording"] {
        if let Ok(candidate) = dir.join(candidate_name).canonicalize()
            && candidate.starts_with(&base) && candidate.is_file() {
                return Some(candidate);
            }
    }
    None
}

/// GET /custom-api/history/connections (auditor/soc/admin read-only)
/// Reads directly from PostgreSQL `guacamole_connection_history` so Auditors never need
/// `ADMINISTER` or connection `READ` grants in Apache Guacamole.
pub async fn list_auditor_history(
    State(state): State<AppState>,
    HistoryReadUser(_user): HistoryReadUser,
    Query(query): Query<HistoryQueryParams>,
) -> ApiResult<Json<Vec<Value>>> {
    let limit = query.limit.unwrap_or(500).clamp(1, 2000);
    let search_pattern = {
        let trimmed = query.search.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(format!("%{}%", trimmed.to_lowercase()))
        }
    };
    let asc = query.order.trim() == "startDate";

    let sql = if asc {
        r#"
        SELECT history_id, username, remote_host, connection_id, connection_name,
               sharing_profile_id, sharing_profile_name, start_date, end_date
        FROM guacamole_connection_history
        WHERE (
            $1::text IS NULL
            OR LOWER(username) LIKE $1
            OR LOWER(connection_name) LIKE $1
            OR LOWER(COALESCE(remote_host, '')) LIKE $1
            OR LOWER(COALESCE(sharing_profile_name, '')) LIKE $1
        )
        ORDER BY start_date ASC
        LIMIT $2
        "#
    } else {
        r#"
        SELECT history_id, username, remote_host, connection_id, connection_name,
               sharing_profile_id, sharing_profile_name, start_date, end_date
        FROM guacamole_connection_history
        WHERE (
            $1::text IS NULL
            OR LOWER(username) LIKE $1
            OR LOWER(connection_name) LIKE $1
            OR LOWER(COALESCE(remote_host, '')) LIKE $1
            OR LOWER(COALESCE(sharing_profile_name, '')) LIKE $1
        )
        ORDER BY start_date DESC
        LIMIT $2
        "#
    };

    let rows: Vec<HistoryRow> = sqlx::query_as(sql)
        .bind(&search_pattern)
        .bind(limit)
        .fetch_all(&state.db)
        .await?;

    let rec_rows: Vec<(String, String, String)> = sqlx::query_as(
        r#"
        SELECT history_id, uuid, log_name
        FROM guac_ui_history_recordings
        WHERE data_source = $1
        "#,
    )
    .bind(&state.config.connection_data_source)
    .fetch_all(&state.db)
    .await
    .unwrap_or_default();

    let mut rec_map: HashMap<String, (String, Vec<String>)> = HashMap::new();
    for (hist_id, uuid, log_name) in rec_rows {
        let entry = rec_map
            .entry(hist_id)
            .or_insert_with(|| (uuid, Vec::new()));
        if !entry.1.contains(&log_name) {
            entry.1.push(log_name);
        }
    }

    let items: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            let id_str = r.history_id.to_string();
            let mut logs_obj = serde_json::Map::new();
            let mut uuid_val: Option<String> = None;

            if let Some((uuid, log_names)) = rec_map.get(&id_str) {
                uuid_val = Some(uuid.clone());
                for ln in log_names {
                    if resolve_recording_file(&state.config.recording_search_path, uuid, ln)
                        .is_some()
                    {
                        logs_obj.insert(
                            ln.clone(),
                            json!({
                                "type": "GUACAMOLE_SESSION_RECORDING",
                                "description": {
                                    "key": "HISTORY.NAME_SESSION_RECORDING"
                                }
                            }),
                        );
                    }
                }
            }

            json!({
                "identifier": id_str,
                "uuid": uuid_val,
                "username": r.username,
                "remoteHost": r.remote_host,
                "connectionIdentifier": r.connection_id.map(|v| v.to_string()),
                "connectionName": r.connection_name,
                "sharingProfileIdentifier": r.sharing_profile_id.map(|v| v.to_string()),
                "sharingProfileName": r.sharing_profile_name,
                "startDate": r.start_date.timestamp_millis(),
                "endDate": r.end_date.map(|d| d.timestamp_millis()),
                "active": r.end_date.is_none(),
                "logs": logs_obj,
            })
        })
        .collect();

    Ok(Json(items))
}

/// GET /custom-api/history/connections/{id}/logs/{name} (auditor/soc/admin read-only)
/// Streams a recorded session directly from the read-only recordings mount and writes an audit event.
pub async fn stream_auditor_recording(
    State(state): State<AppState>,
    headers: HeaderMap,
    RecordingsPlayUser(user): RecordingsPlayUser,
    Path((history_id, log_name)): Path<(String, String)>,
) -> Result<Response, ApiError> {
    if !is_safe_log_segment(&log_name) {
        return Err(ApiError::BadRequest("Invalid recording log name.".into()));
    }

    let uuid: Option<String> = sqlx::query_scalar(
        r#"
        SELECT uuid
        FROM guac_ui_history_recordings
        WHERE data_source = $1
          AND history_id = $2
          AND log_name = $3
        LIMIT 1
        "#,
    )
    .bind(&state.config.connection_data_source)
    .bind(&history_id)
    .bind(&log_name)
    .fetch_optional(&state.db)
    .await?;

    let uuid = uuid.ok_or_else(|| {
        ApiError::NotFound(format!(
            "Recording '{log_name}' for session '{history_id}' is not available."
        ))
    })?;

    let file_path = resolve_recording_file(&state.config.recording_search_path, &uuid, &log_name)
        .ok_or_else(|| {
            ApiError::NotFound("Recording file could not be located on storage.".into())
        })?;

    let file = File::open(&file_path)
        .await
        .map_err(|_| ApiError::NotFound("Recording file is unreadable.".into()))?;

    let actor_ip = extract_client_ip(&headers);
    record_audit_event(
        &state,
        "RECORDING_VIEWED",
        &user.username,
        &actor_ip,
        "recording",
        &history_id,
        "Auditor accessed session recording playback",
        json!({
            "dataSource": state.config.connection_data_source,
            "logName": log_name,
            "uuid": uuid,
        }),
    )
    .await;

    let stream = ReaderStream::new(file);
    let resp = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/octet-stream")
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::from_stream(stream))
        .map_err(|_| ApiError::Internal("Failed to build recording stream response".into()))?;

    Ok(resp)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminateSessionRequest {
    #[serde(default)]
    pub reason: String,
}

/// GET /custom-api/soc/sessions (soc/admin)
/// Lists all live gateway-tracked tunnel sessions enriched with connection metadata from PostgreSQL.
pub async fn list_soc_sessions(
    State(state): State<AppState>,
    SessionsViewUser(_user): SessionsViewUser,
) -> ApiResult<Json<Vec<Value>>> {
    let conn_rows: Vec<(i32, String, String)> = sqlx::query_as(
        "SELECT connection_id, connection_name, LOWER(protocol) FROM guacamole_connection",
    )
    .fetch_all(&state.db)
    .await
    .unwrap_or_default();

    let mut conn_meta: HashMap<String, (String, String)> = HashMap::with_capacity(conn_rows.len());
    for (id, name, proto) in conn_rows {
        conn_meta.insert(id.to_string(), (name, proto));
    }

    let now_ms = now_epoch_ms();
    let tunnels = list_cluster_active_tunnels(&state).await;
    let snapshot: Vec<Value> = tunnels
        .into_iter()
        .map(|t| {
            let (conn_name, proto) = if t.target_type == "c" {
                conn_meta
                    .get(&t.target_id)
                    .cloned()
                    .unwrap_or_else(|| (format!("Connection #{}", t.target_id), String::new()))
            } else {
                (format!("{} #{}", t.target_type, t.target_id), String::new())
            };
            json!({
                "sessionId": t.session_id,
                "dataSource": t.data_source,
                "targetType": t.target_type,
                "targetId": t.target_id,
                "connectionName": conn_name,
                "protocol": proto,
                "username": t.username,
                "remoteHost": t.actor_ip,
                "startDate": t.started_epoch_ms,
                "idleSeconds": now_ms.saturating_sub(t.last_input_epoch_ms) / 1000,
            })
        })
        .collect();

    Ok(Json(snapshot))
}

/// POST /custom-api/soc/sessions/{session_id}/terminate (soc/admin)
/// Immediately terminates an active gateway tunnel session across any replica and appends a tamper-evident audit event.
pub async fn terminate_soc_session(
    State(state): State<AppState>,
    headers: HeaderMap,
    SessionsTerminateUser(user): SessionsTerminateUser,
    Path(session_id): Path<String>,
    Json(payload): Json<TerminateSessionRequest>,
) -> Result<impl IntoResponse, ApiError> {
    let record = request_kill_tunnel(&state, &session_id)
        .await?
        .ok_or_else(|| ApiError::NotFound(format!("Active session '{session_id}' not found.")))?;
    state.metrics.inc_tunnel_termination();

    let reason = {
        let trimmed = payload.reason.trim();
        if trimmed.is_empty() {
            "Force-disconnected by SOC Operator".to_string()
        } else {
            trimmed.chars().take(500).collect()
        }
    };
    let actor_ip = extract_client_ip(&headers);
    record_audit_event(
        &state,
        "SESSION_TERMINATED",
        &user.username,
        &actor_ip,
        "session",
        &session_id,
        &reason,
        json!({
            "dataSource": record.data_source,
            "targetType": record.target_type,
            "targetId": record.target_id,
            "terminatedUser": record.username,
            "via": "soc-gateway",
        }),
    )
    .await;

    Ok((
        StatusCode::OK,
        Json(json!({ "ok": true, "sessionId": session_id })),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_safe_recording_segments_and_uuids() {
        assert!(is_safe_log_segment("recording"));
        assert!(is_safe_log_segment("session-1.guac"));
        assert!(!is_safe_log_segment(""));
        assert!(!is_safe_log_segment(".."));
        assert!(!is_safe_log_segment("../secret"));
        assert!(!is_safe_log_segment("a/b"));

        assert!(is_safe_uuid_dir("8063df49-c55f-347b-802d-0c1168c0c119"));
        assert!(!is_safe_uuid_dir("../../../etc/passwd"));
        assert!(!is_safe_uuid_dir("not-a-uuid"));
    }
}
