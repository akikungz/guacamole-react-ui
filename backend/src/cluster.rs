use std::{
    collections::HashSet,
    sync::Arc,
    time::Duration,
};

use chrono::{DateTime, TimeZone, Utc};
use serde_json::json;
use sqlx::{FromRow, postgres::PgListener};

use crate::{
    error::ApiResult,
    routes::audit::record_audit_event,
    state::{ActiveTunnelTracker, AppState, now_epoch_ms},
};

pub const TUNNEL_CONTROL_CHANNEL: &str = "guac_tunnel_control";
const DEAD_TUNNEL_CLEANUP_LOCK_ID: i64 = 948271628;

#[derive(Debug, Clone)]
pub struct ActiveTunnelRecord {
    pub session_id: String,
    #[allow(dead_code)]
    pub instance_id: String,
    pub username: String,
    pub token_hash: String,
    pub data_source: String,
    pub target_type: String,
    pub target_id: String,
    pub actor_ip: String,
    pub started_epoch_ms: u64,
    pub last_input_epoch_ms: u64,
}

#[derive(FromRow)]
struct ActiveTunnelRow {
    session_id: String,
    instance_id: String,
    username: String,
    token_hash: String,
    data_source: String,
    target_type: String,
    target_id: String,
    actor_ip: String,
    started_at: DateTime<Utc>,
    last_input_at: DateTime<Utc>,
}

impl From<ActiveTunnelRow> for ActiveTunnelRecord {
    fn from(r: ActiveTunnelRow) -> Self {
        Self {
            session_id: r.session_id,
            instance_id: r.instance_id,
            username: r.username,
            token_hash: r.token_hash,
            data_source: r.data_source,
            target_type: r.target_type,
            target_id: r.target_id,
            actor_ip: r.actor_ip,
            started_epoch_ms: r.started_at.timestamp_millis().max(0) as u64,
            last_input_epoch_ms: r.last_input_at.timestamp_millis().max(0) as u64,
        }
    }
}

impl ActiveTunnelRecord {
    fn from_tracker(instance_id: &str, t: &ActiveTunnelTracker) -> Self {
        Self {
            session_id: t.session_id.clone(),
            instance_id: instance_id.to_string(),
            username: t.username.clone(),
            token_hash: t.token_hash.clone(),
            data_source: t.data_source.clone(),
            target_type: t.target_type.clone(),
            target_id: t.target_id.clone(),
            actor_ip: t.actor_ip.clone(),
            started_epoch_ms: t.started_epoch_ms,
            last_input_epoch_ms: t.last_input_epoch_ms(),
        }
    }
}

fn epoch_ms_to_utc(ms: u64) -> DateTime<Utc> {
    let clamped = ms.min(i64::MAX as u64) as i64;
    Utc.timestamp_millis_opt(clamped)
        .single()
        .unwrap_or_else(Utc::now)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ControlMessage {
    Kill(String),
    KillUser(String),
    Touch {
        token_hash: String,
        username: String,
    },
    Evict(String),
    PolicyInvalidate,
    SinksInvalidate,
}

/// Parse a `pg_notify` control payload (`kill:<sid>`, `kill_user:<username>`, `evict:<token_hash>`,
/// `touch:<token_hash>:<username>`, `policy_invalidate`, `sinks_invalidate`).
pub fn parse_control_notification(payload: &str) -> Option<ControlMessage> {
    match payload.trim() {
        "policy_invalidate" => return Some(ControlMessage::PolicyInvalidate),
        "sinks_invalidate" => return Some(ControlMessage::SinksInvalidate),
        _ => {}
    }
    let mut parts = payload.splitn(3, ':');
    let kind = parts.next()?;
    match kind {
        "kill" => {
            let sid = payload.strip_prefix("kill:")?.trim();
            if sid.is_empty() {
                None
            } else {
                Some(ControlMessage::Kill(sid.to_string()))
            }
        }
        "kill_user" => {
            let username = payload.strip_prefix("kill_user:")?.trim();
            if username.is_empty() {
                None
            } else {
                Some(ControlMessage::KillUser(username.to_string()))
            }
        }
        "evict" => {
            let token_hash = payload.strip_prefix("evict:")?.trim();
            if token_hash.is_empty() {
                None
            } else {
                Some(ControlMessage::Evict(token_hash.to_string()))
            }
        }
        "touch" => {
            let token_hash = parts.next()?.trim();
            let username = parts.next().unwrap_or("");
            if token_hash.is_empty() && username.is_empty() {
                None
            } else {
                Some(ControlMessage::Touch {
                    token_hash: token_hash.to_string(),
                    username: username.to_string(),
                })
            }
        }
        _ => None,
    }
}

pub async fn register_active_tunnel(state: &AppState, tracker: Arc<ActiveTunnelTracker>) {
    let session_id = tracker.session_id.clone();
    let username = tracker.username.clone();
    let token_hash = tracker.token_hash.clone();
    let data_source = tracker.data_source.clone();
    let target_type = tracker.target_type.clone();
    let target_id = tracker.target_id.clone();
    let actor_ip = tracker.actor_ip.clone();
    let started_at = epoch_ms_to_utc(tracker.started_epoch_ms);
    let last_input_at = epoch_ms_to_utc(tracker.last_input_epoch_ms());

    {
        let mut active = state.active_tunnels.write().await;
        active.insert(session_id.clone(), tracker);
    }

    let res = sqlx::query(
        r#"
        INSERT INTO guac_ui_active_tunnels (
            session_id, instance_id, username, token_hash,
            data_source, target_type, target_id, actor_ip,
            started_at, last_input_at, heartbeat_at, kill_requested
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW(), FALSE)
        ON CONFLICT (session_id) DO UPDATE SET
            instance_id   = EXCLUDED.instance_id,
            heartbeat_at  = NOW(),
            last_input_at = GREATEST(guac_ui_active_tunnels.last_input_at, EXCLUDED.last_input_at)
        "#,
    )
    .bind(&session_id)
    .bind(&state.instance_id)
    .bind(&username)
    .bind(&token_hash)
    .bind(&data_source)
    .bind(&target_type)
    .bind(&target_id)
    .bind(&actor_ip)
    .bind(started_at)
    .bind(last_input_at)
    .execute(&state.db)
    .await;

    if let Err(err) = res {
        tracing::warn!(error = %err, session_id = %session_id, "Failed to register active tunnel in DB (continuing locally)");
    }
}

pub async fn unregister_active_tunnel(state: &AppState, session_id: &str) {
    {
        let mut active = state.active_tunnels.write().await;
        active.remove(session_id);
    }

    if let Err(err) = sqlx::query("DELETE FROM guac_ui_active_tunnels WHERE session_id = $1")
        .bind(session_id)
        .execute(&state.db)
        .await
    {
        tracing::warn!(error = %err, session_id = %session_id, "Failed to unregister active tunnel from DB");
    }
}

pub async fn request_kill_tunnel(
    state: &AppState,
    session_id: &str,
) -> ApiResult<Option<ActiveTunnelRecord>> {
    let local_record = {
        let guard = state.active_tunnels.read().await;
        guard.get(session_id).map(|tracker| {
            tracker.request_kill();
            ActiveTunnelRecord::from_tracker(&state.instance_id, tracker)
        })
    };

    let db_row: Option<ActiveTunnelRow> = sqlx::query_as(
        r#"
        UPDATE guac_ui_active_tunnels
        SET kill_requested = TRUE
        WHERE session_id = $1
        RETURNING session_id, instance_id, username, token_hash,
                  data_source, target_type, target_id, actor_ip,
                  started_at, last_input_at
        "#,
    )
    .bind(session_id)
    .fetch_optional(&state.db)
    .await?;

    let notify_payload = format!("kill:{session_id}");
    if let Err(err) = sqlx::query("SELECT pg_notify($1, $2)")
        .bind(TUNNEL_CONTROL_CHANNEL)
        .bind(&notify_payload)
        .execute(&state.db)
        .await
    {
        tracing::warn!(error = %err, session_id = %session_id, "Failed to broadcast tunnel kill notification");
    }

    if let Some(row) = db_row {
        Ok(Some(row.into()))
    } else {
        Ok(local_record)
    }
}

pub async fn touch_cluster_tunnels(state: &AppState, token_hash: &str, username: &str) -> usize {
    let local_count = state.touch_user_tunnels(token_hash, username).await;

    let db_affected = match sqlx::query(
        r#"
        UPDATE guac_ui_active_tunnels
        SET last_input_at = NOW(), heartbeat_at = NOW()
        WHERE kill_requested = FALSE
          AND (token_hash = $1 OR ($2 <> '' AND username = $2))
        "#,
    )
    .bind(token_hash)
    .bind(username)
    .execute(&state.db)
    .await
    {
        Ok(done) => done.rows_affected() as usize,
        Err(err) => {
            tracing::warn!(error = %err, "Failed to update tunnel keepalive in DB");
            0
        }
    };

    let notify_payload = format!("touch:{token_hash}:{username}");
    if let Err(err) = sqlx::query("SELECT pg_notify($1, $2)")
        .bind(TUNNEL_CONTROL_CHANNEL)
        .bind(&notify_payload)
        .execute(&state.db)
        .await
    {
        tracing::warn!(error = %err, "Failed to broadcast tunnel keepalive notification");
    }

    local_count.max(db_affected)
}

pub async fn broadcast_token_evict(state: &AppState, token_hash: &str) {
    let notify_payload = format!("evict:{token_hash}");
    if let Err(err) = sqlx::query("SELECT pg_notify($1, $2)")
        .bind(TUNNEL_CONTROL_CHANNEL)
        .bind(&notify_payload)
        .execute(&state.db)
        .await
    {
        tracing::warn!(error = %err, "Failed to broadcast auth cache eviction notification");
    }
}

pub async fn broadcast_policy_invalidate(state: &AppState) {
    if let Err(err) = sqlx::query("SELECT pg_notify($1, $2)")
        .bind(TUNNEL_CONTROL_CHANNEL)
        .bind("policy_invalidate")
        .execute(&state.db)
        .await
    {
        tracing::warn!(error = %err, "Failed to broadcast security policy invalidation notification");
    }
}

pub async fn broadcast_sinks_invalidate(state: &AppState) {
    if let Err(err) = sqlx::query("SELECT pg_notify($1, $2)")
        .bind(TUNNEL_CONTROL_CHANNEL)
        .bind("sinks_invalidate")
        .execute(&state.db)
        .await
    {
        tracing::warn!(error = %err, "Failed to broadcast log sinks invalidation notification");
    }
}

/// Immediately evict cached tokens, revoke pending access grants/SSO tickets, and terminate
/// every active gateway tunnel owned by `username` across all replicas.
pub async fn terminate_all_user_sessions(
    state: &AppState,
    username: &str,
    actor: &str,
    actor_ip: &str,
    reason: &str,
) -> usize {
    let trimmed = username.trim();
    if trimmed.is_empty() {
        return 0;
    }

    // 1. Evict and revoke all cached auth entries for this user locally.
    state
        .evict_and_revoke_user_tokens(trimmed, Duration::from_secs(65 * 60))
        .await;

    // 2. Immediately kill all matching local tunnels.
    let mut killed_ids: Vec<String> = Vec::new();
    {
        let guard = state.active_tunnels.read().await;
        for tracker in guard.values() {
            if tracker.username.eq_ignore_ascii_case(trimmed) {
                tracker.request_kill();
                killed_ids.push(tracker.session_id.clone());
            }
        }
    }

    // 3. Mark matching cluster tunnels kill_requested in PostgreSQL.
    match sqlx::query_as::<_, (String,)>(
        r#"
        UPDATE guac_ui_active_tunnels
        SET kill_requested = TRUE
        WHERE LOWER(username) = LOWER($1)
          AND kill_requested = FALSE
        RETURNING session_id
        "#,
    )
    .bind(trimmed)
    .fetch_all(&state.db)
    .await
    {
        Ok(rows) => {
            for (sid,) in rows {
                if !killed_ids.contains(&sid) {
                    killed_ids.push(sid);
                }
            }
        }
        Err(err) => {
            tracing::warn!(error = %err, username = %trimmed, "Failed to flag user tunnels kill_requested in DB");
        }
    }

    // 4. Delete pending access justification grants and one-time SSO handoff tickets.
    let _ = sqlx::query("DELETE FROM guac_ui_access_grants WHERE LOWER(username) = LOWER($1)")
        .bind(trimmed)
        .execute(&state.db)
        .await;
    let _ = sqlx::query("DELETE FROM guac_ui_oidc_tickets WHERE LOWER(username) = LOWER($1)")
        .bind(trimmed)
        .execute(&state.db)
        .await;

    // 5. Notify peer replicas to immediately evict auth cache and kill tunnels for this user.
    let notify_payload = format!("kill_user:{trimmed}");
    if let Err(err) = sqlx::query("SELECT pg_notify($1, $2)")
        .bind(TUNNEL_CONTROL_CHANNEL)
        .bind(&notify_payload)
        .execute(&state.db)
        .await
    {
        tracing::warn!(error = %err, username = %trimmed, "Failed to broadcast kill_user notification");
    }

    // 6. Emit tamper-evident audit records for each terminated tunnel session.
    for sid in &killed_ids {
        record_audit_event(
            state,
            "SESSION_TERMINATED",
            actor,
            actor_ip,
            "session",
            sid,
            reason,
            json!({
                "terminatedUser": trimmed,
                "via": "user-offboarding",
            }),
        )
        .await;
    }

    killed_ids.len()
}

pub async fn list_cluster_active_tunnels(state: &AppState) -> Vec<ActiveTunnelRecord> {
    let mut results = Vec::new();
    let mut seen = HashSet::new();

    match sqlx::query_as::<_, ActiveTunnelRow>(
        r#"
        SELECT session_id, instance_id, username, token_hash,
               data_source, target_type, target_id, actor_ip,
               started_at, last_input_at
        FROM guac_ui_active_tunnels
        WHERE kill_requested = FALSE
          AND heartbeat_at > NOW() - INTERVAL '30 seconds'
        ORDER BY started_at DESC
        "#,
    )
    .fetch_all(&state.db)
    .await
    {
        Ok(rows) => {
            for row in rows {
                seen.insert(row.session_id.clone());
                results.push(row.into());
            }
        }
        Err(err) => {
            tracing::warn!(error = %err, "Failed to query cluster active tunnels; falling back to local memory");
        }
    }

    let guard = state.active_tunnels.read().await;
    for tracker in guard.values() {
        if !tracker.is_killed() && !seen.contains(&tracker.session_id) {
            results.push(ActiveTunnelRecord::from_tracker(&state.instance_id, tracker));
        }
    }

    // Ensure consistent newest-first ordering across merged local/DB records.
    results.sort_by(|a, b| b.started_epoch_ms.cmp(&a.started_epoch_ms));
    let _ = now_epoch_ms();
    results
}

pub fn spawn_cluster_sync_task(state: AppState) {
    // Task 1: Real-time LISTEN/NOTIFY receiver with automatic reconnect across DB failover.
    let listen_state = state.clone();
    tokio::spawn(async move {
        loop {
            match run_control_listener(&listen_state).await {
                Ok(()) => {}
                Err(err) => {
                    tracing::warn!(error = %err, "Cluster control listener disconnected; reconnecting in 1s");
                }
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
    });

    // Task 2: Periodic heartbeat, kill-flag fallback polling, and dead-pod row cleanup.
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(3));
        loop {
            interval.tick().await;
            sync_local_tunnels_heartbeat(&state).await;
        }
    });
}

async fn run_control_listener(state: &AppState) -> Result<(), sqlx::Error> {
    let mut listener = PgListener::connect_with(&state.db).await?;
    listener.listen(TUNNEL_CONTROL_CHANNEL).await?;
    tracing::info!(channel = TUNNEL_CONTROL_CHANNEL, instance_id = %state.instance_id, "Cluster control listener active");

    loop {
        let notification = listener.recv().await?;
        let Some(msg) = parse_control_notification(notification.payload()) else {
            continue;
        };

        match msg {
            ControlMessage::Kill(session_id) => {
                let guard = state.active_tunnels.read().await;
                if let Some(tracker) = guard.get(&session_id) {
                    tracing::info!(session_id = %session_id, "Received remote kill notification");
                    tracker.request_kill();
                }
            }
            ControlMessage::KillUser(username) => {
                state
                    .evict_and_revoke_user_tokens(&username, Duration::from_secs(65 * 60))
                    .await;
                let guard = state.active_tunnels.read().await;
                for tracker in guard.values() {
                    if tracker.username.eq_ignore_ascii_case(&username) {
                        tracing::info!(
                            session_id = %tracker.session_id,
                            username = %username,
                            "Received remote kill_user notification"
                        );
                        tracker.request_kill();
                    }
                }
            }
            ControlMessage::Touch {
                token_hash,
                username,
            } => {
                let _ = state.touch_user_tunnels(&token_hash, &username).await;
            }
            ControlMessage::Evict(token_hash) => {
                {
                    let mut cache = state.auth_cache.write().await;
                    cache.remove(&token_hash);
                }
                state
                    .mark_token_revoked(token_hash, Duration::from_secs(65 * 60))
                    .await;
            }
            ControlMessage::PolicyInvalidate => {
                state.invalidate_policy_cache().await;
            }
            ControlMessage::SinksInvalidate => {
                state.invalidate_sinks_cache().await;
            }
        }
    }
}

async fn sync_local_tunnels_heartbeat(state: &AppState) {
    let snapshot: Vec<ActiveTunnelRecord> = {
        let guard = state.active_tunnels.read().await;
        guard
            .values()
            .filter(|t| !t.is_killed())
            .map(|t| ActiveTunnelRecord::from_tracker(&state.instance_id, t))
            .collect()
    };

    for rec in snapshot {
        let started_at = epoch_ms_to_utc(rec.started_epoch_ms);
        let last_input_at = epoch_ms_to_utc(rec.last_input_epoch_ms);
        let _ = sqlx::query(
            r#"
            INSERT INTO guac_ui_active_tunnels (
                session_id, instance_id, username, token_hash,
                data_source, target_type, target_id, actor_ip,
                started_at, last_input_at, heartbeat_at, kill_requested
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW(), FALSE)
            ON CONFLICT (session_id) DO UPDATE SET
                instance_id   = EXCLUDED.instance_id,
                heartbeat_at  = NOW(),
                last_input_at = GREATEST(guac_ui_active_tunnels.last_input_at, EXCLUDED.last_input_at)
            "#,
        )
        .bind(&rec.session_id)
        .bind(&state.instance_id)
        .bind(&rec.username)
        .bind(&rec.token_hash)
        .bind(&rec.data_source)
        .bind(&rec.target_type)
        .bind(&rec.target_id)
        .bind(&rec.actor_ip)
        .bind(started_at)
        .bind(last_input_at)
        .execute(&state.db)
        .await;
    }

    // Fallback poll ensures kill delivery even if a NOTIFY was missed during DB failover.
    if let Ok(rows) = sqlx::query_as::<_, (String,)>(
        "SELECT session_id FROM guac_ui_active_tunnels WHERE instance_id = $1 AND kill_requested = TRUE",
    )
    .bind(&state.instance_id)
    .fetch_all(&state.db)
    .await
    {
        if !rows.is_empty() {
            let guard = state.active_tunnels.read().await;
            for (sid,) in rows {
                if let Some(tracker) = guard.get(&sid) {
                    if !tracker.is_killed() {
                        tracing::info!(session_id = %sid, "Applying kill_requested from DB poll");
                        tracker.request_kill();
                    }
                }
            }
        }
    }

    // Best-effort dead-pod row cleanup guarded by an advisory lock.
    if let Ok(mut tx) = state.db.begin().await {
        let locked: bool = sqlx::query_scalar("SELECT pg_try_advisory_xact_lock($1)")
            .bind(DEAD_TUNNEL_CLEANUP_LOCK_ID)
            .fetch_one(&mut *tx)
            .await
            .unwrap_or(false);
        if locked {
            let _ = sqlx::query(
                "DELETE FROM guac_ui_active_tunnels WHERE heartbeat_at < NOW() - INTERVAL '45 seconds'",
            )
            .execute(&mut *tx)
            .await;
            let _ = tx.commit().await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{ControlMessage, parse_control_notification};

    #[test]
    fn parses_kill_evict_and_touch_notifications() {
        assert_eq!(
            parse_control_notification("kill:ws-1234"),
            Some(ControlMessage::Kill("ws-1234".into()))
        );
        assert_eq!(
            parse_control_notification("kill:http:5678"),
            Some(ControlMessage::Kill("http:5678".into()))
        );
        assert_eq!(
            parse_control_notification("kill_user:alice"),
            Some(ControlMessage::KillUser("alice".into()))
        );
        assert_eq!(
            parse_control_notification("kill_user:corp\\bob"),
            Some(ControlMessage::KillUser("corp\\bob".into()))
        );
        assert_eq!(
            parse_control_notification("evict:deadbeef"),
            Some(ControlMessage::Evict("deadbeef".into()))
        );
        assert_eq!(
            parse_control_notification("touch:abc123:alice"),
            Some(ControlMessage::Touch {
                token_hash: "abc123".into(),
                username: "alice".into(),
            })
        );
        assert_eq!(
            parse_control_notification("touch:abc123:domain:alice"),
            Some(ControlMessage::Touch {
                token_hash: "abc123".into(),
                username: "domain:alice".into(),
            })
        );
        assert_eq!(
            parse_control_notification("touch:abc123:"),
            Some(ControlMessage::Touch {
                token_hash: "abc123".into(),
                username: String::new(),
            })
        );
        assert_eq!(
            parse_control_notification("policy_invalidate"),
            Some(ControlMessage::PolicyInvalidate)
        );
        assert_eq!(
            parse_control_notification("sinks_invalidate"),
            Some(ControlMessage::SinksInvalidate)
        );
    }

    #[test]
    fn rejects_malformed_notifications() {
        assert_eq!(parse_control_notification(""), None);
        assert_eq!(parse_control_notification("kill:"), None);
        assert_eq!(parse_control_notification("kill:   "), None);
        assert_eq!(parse_control_notification("kill_user:"), None);
        assert_eq!(parse_control_notification("kill_user:   "), None);
        assert_eq!(parse_control_notification("evict:"), None);
        assert_eq!(parse_control_notification("touch::"), None);
        assert_eq!(parse_control_notification("unknown:xyz"), None);
    }
}
