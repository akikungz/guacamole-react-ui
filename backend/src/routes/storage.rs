use std::{
    fs,
    path::{Path as FsPath, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use axum::{Json, extract::State, http::HeaderMap};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::{
    auth::{RecordingStorageReadUser, RecordingsManageUser, extract_client_ip},
    error::{ApiError, ApiResult},
    routes::{audit::record_audit_event, compliance::is_safe_uuid_dir},
    state::AppState,
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingStorageStatus {
    pub recording_path: String,
    pub path_exists: bool,
    pub path_writable: bool,
    pub disk_total_bytes: u64,
    pub disk_used_bytes: u64,
    pub disk_available_bytes: u64,
    pub disk_usage_percent: f64,
    pub recording_dirs_count: usize,
    pub recording_files_count: usize,
    pub recordings_bytes: u64,
    pub oldest_recording_at: Option<i64>,
    pub newest_recording_at: Option<i64>,
    pub retention_days: i16,
    pub expired_dirs_count: usize,
    pub expired_bytes: u64,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PurgeRecordingsRequest {
    pub retention_days: Option<i16>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PurgeRecordingsResponse {
    pub ok: bool,
    pub retention_days: i16,
    pub deleted_dirs: usize,
    pub deleted_files: usize,
    pub freed_bytes: u64,
    pub message: String,
}

#[derive(Debug, Clone)]
struct ScannedRecordingDir {
    uuid: String,
    path: PathBuf,
    files_count: usize,
    total_bytes: u64,
    latest_mtime_ms: i64,
}

fn system_time_to_ms(t: SystemTime) -> i64 {
    t.duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[cfg(unix)]
fn stat_filesystem(path: &FsPath) -> Option<(u64, u64)> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    let c_path = CString::new(path.as_os_str().as_bytes()).ok()?;
    let mut stat: libc::statvfs = unsafe { std::mem::zeroed() };
    let rc = unsafe { libc::statvfs(c_path.as_ptr(), &mut stat) };
    if rc != 0 {
        return None;
    }
    let frsize = if stat.f_frsize > 0 {
        stat.f_frsize as u64
    } else {
        stat.f_bsize as u64
    };
    let total = (stat.f_blocks as u64).saturating_mul(frsize);
    let avail = (stat.f_bavail as u64).saturating_mul(frsize);
    Some((total, avail))
}

#[cfg(not(unix))]
fn stat_filesystem(_path: &FsPath) -> Option<(u64, u64)> {
    None
}

#[cfg(unix)]
fn check_dir_writable(path: &FsPath) -> bool {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    let Ok(c_path) = CString::new(path.as_os_str().as_bytes()) else {
        return false;
    };
    unsafe { libc::access(c_path.as_ptr(), libc::W_OK | libc::X_OK) == 0 }
}

#[cfg(not(unix))]
fn check_dir_writable(path: &FsPath) -> bool {
    fs::metadata(path)
        .map(|m| m.is_dir() && !m.permissions().readonly())
        .unwrap_or(false)
}

fn scan_recording_dirs_sync(base_path: &FsPath) -> Vec<ScannedRecordingDir> {
    let Ok(entries) = fs::read_dir(base_path) else {
        return Vec::new();
    };

    let mut out = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.is_dir() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if !is_safe_uuid_dir(name) {
            continue;
        }

        let mut latest_mtime = meta.modified().unwrap_or(UNIX_EPOCH);
        let mut files_count = 0usize;
        let mut total_bytes = 0u64;

        if let Ok(children) = fs::read_dir(&path) {
            for child in children.flatten() {
                let child_path = child.path();
                let Ok(cmeta) = fs::symlink_metadata(&child_path) else {
                    continue;
                };
                if cmeta.file_type().is_symlink() || !cmeta.is_file() {
                    continue;
                }
                files_count += 1;
                total_bytes = total_bytes.saturating_add(cmeta.len());
                if let Ok(mtime) = cmeta.modified()
                    && mtime > latest_mtime {
                        latest_mtime = mtime;
                    }
            }
        }

        out.push(ScannedRecordingDir {
            uuid: name.to_string(),
            path,
            files_count,
            total_bytes,
            latest_mtime_ms: system_time_to_ms(latest_mtime),
        });
    }
    out
}

fn compute_cutoff_ms(now_ms: i64, retention_days: i16) -> Option<i64> {
    if retention_days <= 0 {
        return None;
    }
    let window_ms = i64::from(retention_days).saturating_mul(86_400_000);
    Some(now_ms.saturating_sub(window_ms))
}

async fn fetch_configured_retention_days(state: &AppState) -> ApiResult<i16> {
    let days: Option<i16> = sqlx::query_scalar(
        "SELECT recording_retention_days FROM guac_ui_security_policy WHERE id = 1",
    )
    .fetch_optional(&state.db)
    .await?;
    Ok(days.unwrap_or(90))
}

/// GET /custom-api/storage/recordings (Admin & Auditor)
pub async fn get_recording_storage(
    State(state): State<AppState>,
    RecordingStorageReadUser(_user): RecordingStorageReadUser,
) -> ApiResult<Json<RecordingStorageStatus>> {
    let retention_days = fetch_configured_retention_days(&state).await?;
    let rec_path = state.config.recording_search_path.clone();

    let status = tokio::task::spawn_blocking(move || {
        let path = FsPath::new(&rec_path);
        let path_exists = path.is_dir();
        let path_writable = path_exists && check_dir_writable(path);

        let (disk_total_bytes, disk_available_bytes) = if path_exists {
            stat_filesystem(path).unwrap_or((0, 0))
        } else {
            (0, 0)
        };
        let disk_used_bytes = disk_total_bytes.saturating_sub(disk_available_bytes);
        let disk_usage_percent = if disk_total_bytes > 0 {
            ((disk_used_bytes as f64 / disk_total_bytes as f64) * 1000.0).round() / 10.0
        } else {
            0.0
        };

        let dirs = if path_exists {
            scan_recording_dirs_sync(path)
        } else {
            Vec::new()
        };

        let now_ms = system_time_to_ms(SystemTime::now());
        let cutoff_ms = compute_cutoff_ms(now_ms, retention_days);

        let mut recording_files_count = 0usize;
        let mut recordings_bytes = 0u64;
        let mut oldest_recording_at: Option<i64> = None;
        let mut newest_recording_at: Option<i64> = None;
        let mut expired_dirs_count = 0usize;
        let mut expired_bytes = 0u64;

        for d in &dirs {
            recording_files_count += d.files_count;
            recordings_bytes = recordings_bytes.saturating_add(d.total_bytes);
            if d.latest_mtime_ms > 0 {
                oldest_recording_at = Some(
                    oldest_recording_at
                        .map(|cur| cur.min(d.latest_mtime_ms))
                        .unwrap_or(d.latest_mtime_ms),
                );
                newest_recording_at = Some(
                    newest_recording_at
                        .map(|cur| cur.max(d.latest_mtime_ms))
                        .unwrap_or(d.latest_mtime_ms),
                );
            }
            if let Some(cutoff) = cutoff_ms
                && d.latest_mtime_ms > 0 && d.latest_mtime_ms < cutoff {
                    expired_dirs_count += 1;
                    expired_bytes = expired_bytes.saturating_add(d.total_bytes);
                }
        }

        RecordingStorageStatus {
            recording_path: rec_path,
            path_exists,
            path_writable,
            disk_total_bytes,
            disk_used_bytes,
            disk_available_bytes,
            disk_usage_percent,
            recording_dirs_count: dirs.len(),
            recording_files_count,
            recordings_bytes,
            oldest_recording_at,
            newest_recording_at,
            retention_days,
            expired_dirs_count,
            expired_bytes,
        }
    })
    .await
    .map_err(|e| ApiError::Internal(format!("Storage scan task failed: {e}")))?;

    Ok(Json(status))
}

async fn execute_recording_purge(
    state: &AppState,
    retention_days: i16,
    actor: &str,
    actor_ip: &str,
    record_even_if_zero: bool,
) -> ApiResult<PurgeRecordingsResponse> {
    let rec_path = state.config.recording_search_path.clone();
    let now_ms = system_time_to_ms(SystemTime::now());
    let Some(cutoff_ms) = compute_cutoff_ms(now_ms, retention_days) else {
        return Err(ApiError::BadRequest(
            "Recording retention is disabled (Keep forever). Choose a retention window of 1–3650 days first."
                .into(),
        ));
    };

    let (deleted_uuids, deleted_files, freed_bytes) = tokio::task::spawn_blocking(move || {
        let base = FsPath::new(&rec_path);
        if !base.is_dir() {
            return (Vec::new(), 0usize, 0u64);
        }
        let dirs = scan_recording_dirs_sync(base);
        let mut deleted_uuids = Vec::new();
        let mut deleted_files = 0usize;
        let mut freed_bytes = 0u64;

        for d in dirs {
            if d.latest_mtime_ms <= 0 || d.latest_mtime_ms >= cutoff_ms {
                continue;
            }
            if fs::remove_dir_all(&d.path).is_ok() {
                deleted_uuids.push(d.uuid);
                deleted_files += d.files_count;
                freed_bytes = freed_bytes.saturating_add(d.total_bytes);
            }
        }
        (deleted_uuids, deleted_files, freed_bytes)
    })
    .await
    .map_err(|e| ApiError::Internal(format!("Recording purge task failed: {e}")))?;

    if !deleted_uuids.is_empty() {
        let _ = sqlx::query("DELETE FROM guac_ui_history_recordings WHERE uuid = ANY($1)")
            .bind(&deleted_uuids)
            .execute(&state.db)
            .await;
    }

    let deleted_dirs = deleted_uuids.len();
    if deleted_dirs > 0 || record_even_if_zero {
        record_audit_event(
            state,
            "RECORDINGS_PURGED",
            actor,
            actor_ip,
            "recording_storage",
            &state.config.recording_search_path,
            &format!("Purged session recordings older than {retention_days} days"),
            json!({
                "retentionDays": retention_days,
                "deletedDirs": deleted_dirs,
                "deletedFiles": deleted_files,
                "freedBytes": freed_bytes,
            }),
        )
        .await;
    }

    if deleted_dirs > 0 {
        tracing::info!(
            actor,
            retention_days,
            deleted_dirs,
            deleted_files,
            freed_bytes,
            "Purged expired session recordings"
        );
    }

    let message = if deleted_dirs == 0 {
        format!("No session recordings older than {retention_days} day(s) found.")
    } else {
        format!(
            "Purged {deleted_dirs} expired session recording(s) older than {retention_days} day(s)."
        )
    };

    Ok(PurgeRecordingsResponse {
        ok: true,
        retention_days,
        deleted_dirs,
        deleted_files,
        freed_bytes,
        message,
    })
}

/// POST /custom-api/storage/recordings/purge (Admin only)
pub async fn purge_expired_recordings(
    State(state): State<AppState>,
    headers: HeaderMap,
    RecordingsManageUser(user): RecordingsManageUser,
    payload: Option<Json<PurgeRecordingsRequest>>,
) -> ApiResult<Json<PurgeRecordingsResponse>> {
    let requested = payload.and_then(|Json(p)| p.retention_days);
    let retention_days = match requested {
        Some(days) => {
            if !(1..=3650).contains(&days) {
                return Err(ApiError::BadRequest(
                    "retentionDays must be between 1 and 3650.".into(),
                ));
            }
            days
        }
        None => fetch_configured_retention_days(&state).await?,
    };

    let actor_ip = extract_client_ip(&headers);
    let res = execute_recording_purge(&state, retention_days, &user.username, &actor_ip, true).await?;
    Ok(Json(res))
}

/// Periodic background worker enforcing `recording_retention_days` on `/record`.
pub fn spawn_recording_retention_task(state: AppState) {
    tokio::spawn(async move {
        // Initial delay so startup migrations & health checks finish first.
        tokio::time::sleep(Duration::from_secs(45)).await;
        let mut interval = tokio::time::interval(Duration::from_secs(6 * 3600));
        loop {
            interval.tick().await;
            let Ok(days) = fetch_configured_retention_days(&state).await else {
                continue;
            };
            if days <= 0 {
                continue;
            }
            let Ok(mut conn) = state.db.acquire().await else {
                continue;
            };
            let acquired: bool = sqlx::query_scalar("SELECT pg_try_advisory_lock(948271627)")
                .fetch_one(&mut *conn)
                .await
                .unwrap_or(false);
            if !acquired {
                continue;
            }
            if let Err(err) = execute_recording_purge(&state, days, "system", "", false).await {
                tracing::warn!(error = %err, "Scheduled recording retention sweep failed");
            }
            let _ = sqlx::query("SELECT pg_advisory_unlock(948271627)")
                .execute(&mut *conn)
                .await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_retention_cutoff_correctly() {
        let now = 1_800_000_000_000i64;
        assert_eq!(compute_cutoff_ms(now, 0), None);
        assert_eq!(compute_cutoff_ms(now, -5), None);
        assert_eq!(
            compute_cutoff_ms(now, 90),
            Some(now - 90 * 86_400_000)
        );
    }

    #[test]
    fn scans_only_valid_uuid_recording_directories() {
        let tmp = std::env::temp_dir().join(format!(
            "guac-storage-test-{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&tmp).unwrap();

        let valid_uuid = "52871880-4953-3c46-9b3a-a2ed9b9cbc89";
        let valid_dir = tmp.join(valid_uuid);
        fs::create_dir_all(&valid_dir).unwrap();
        fs::write(valid_dir.join("recording"), vec![b'x'; 2048]).unwrap();

        // Non-UUID folders or stray root files must never be counted or touched
        let non_uuid_dir = tmp.join("keep-me-not-a-uuid");
        fs::create_dir_all(&non_uuid_dir).unwrap();
        fs::write(non_uuid_dir.join("file.txt"), b"safe").unwrap();
        fs::write(tmp.join("stray-file"), b"safe").unwrap();

        let scanned = scan_recording_dirs_sync(&tmp);
        assert_eq!(scanned.len(), 1);
        assert_eq!(scanned[0].uuid, valid_uuid);
        assert_eq!(scanned[0].files_count, 1);
        assert_eq!(scanned[0].total_bytes, 2048);

        let _ = fs::remove_dir_all(&tmp);
    }
}
