use std::{
    collections::{HashMap, HashSet},
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use reqwest::{Client, redirect::Policy};
use sqlx::{FromRow, PgPool};
use tokio::sync::{Mutex, Notify, RwLock};
use uuid::Uuid;

use crate::{auth::AuthenticatedUser, config::Config, error::ApiResult};

pub fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Clone)]
pub struct CachedAuth {
    pub user: AuthenticatedUser,
    pub expires_at: Instant,
}

#[derive(Debug, Clone, Copy)]
pub struct SecurityPolicySnapshot {
    pub enforce_recording: bool,
    pub idle_timeout_minutes: i16,
    pub require_access_reason: bool,
}

#[derive(FromRow)]
struct PolicyRow {
    enforce_recording: bool,
    idle_timeout_minutes: i16,
    require_access_reason: bool,
}

pub struct ActiveTunnelTracker {
    pub session_id: String,
    pub username: String,
    pub token_hash: String,
    pub data_source: String,
    pub target_type: String,
    pub target_id: String,
    pub actor_ip: String,
    pub started_at: Instant,
    pub started_epoch_ms: u64,
    pub last_input_ms: AtomicU64,
    pub logged_streams: Mutex<HashSet<String>>,
    pub killed: AtomicBool,
    pub kill_notify: Notify,
}

impl ActiveTunnelTracker {
    pub fn new(
        session_id: String,
        username: String,
        token_hash: String,
        data_source: String,
        target_type: String,
        target_id: String,
        actor_ip: String,
    ) -> Self {
        let now_ms = now_epoch_ms();
        Self {
            session_id,
            username,
            token_hash,
            data_source,
            target_type,
            target_id,
            actor_ip,
            started_at: Instant::now(),
            started_epoch_ms: now_ms,
            last_input_ms: AtomicU64::new(now_ms),
            logged_streams: Mutex::new(HashSet::new()),
            killed: AtomicBool::new(false),
            kill_notify: Notify::new(),
        }
    }

    pub fn request_kill(&self) {
        self.killed.store(true, Ordering::SeqCst);
        self.kill_notify.notify_waiters();
    }

    pub fn is_killed(&self) -> bool {
        self.killed.load(Ordering::SeqCst)
    }

    pub fn touch(&self) {
        self.last_input_ms.store(now_epoch_ms(), Ordering::Relaxed);
    }

    pub fn last_input_epoch_ms(&self) -> u64 {
        self.last_input_ms.load(Ordering::Relaxed)
    }

    pub fn idle_elapsed_ms(&self) -> u64 {
        let last = self.last_input_ms.load(Ordering::Relaxed);
        now_epoch_ms().saturating_sub(last)
    }

    pub async fn mark_stream_logged(&self, stream_key: &str) -> bool {
        let mut set = self.logged_streams.lock().await;
        set.insert(stream_key.to_string())
    }
}

#[derive(Clone)]
pub struct AppState {
    pub instance_id: String,
    pub db: PgPool,
    pub http: Client,
    pub proxy_http: Client,
    pub config: Arc<Config>,
    pub auth_cache: Arc<RwLock<HashMap<String, CachedAuth>>>,
    pub policy_cache: Arc<RwLock<Option<(SecurityPolicySnapshot, Instant)>>>,
    pub active_tunnels: Arc<RwLock<HashMap<String, Arc<ActiveTunnelTracker>>>>,
}

impl AppState {
    pub fn new(db: PgPool, config: Config) -> Self {
        let instance_id = std::env::var("HOSTNAME")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("api-{}", Uuid::new_v4()));
        let http = Client::builder()
            .timeout(Duration::from_secs(10))
            .build()
            .expect("failed to build reqwest client");
        let proxy_http = Client::builder()
            .connect_timeout(Duration::from_secs(3))
            .read_timeout(Duration::from_secs(3600))
            .redirect(Policy::none())
            .build()
            .expect("failed to build reqwest proxy client");
        Self {
            instance_id,
            db,
            http,
            proxy_http,
            config: Arc::new(config),
            auth_cache: Arc::new(RwLock::new(HashMap::new())),
            policy_cache: Arc::new(RwLock::new(None)),
            active_tunnels: Arc::new(RwLock::new(HashMap::new())),
        }
    }

    /// Fetch the effective security policy with a short 10s cache. Fails closed on DB error.
    pub async fn get_security_policy(&self) -> ApiResult<SecurityPolicySnapshot> {
        let now = Instant::now();
        {
            let guard = self.policy_cache.read().await;
            if let Some((snap, expires_at)) = &*guard {
                if *expires_at > now {
                    return Ok(*snap);
                }
            }
        }

        let row: Option<PolicyRow> = sqlx::query_as(
            r#"
            SELECT enforce_recording, idle_timeout_minutes, require_access_reason
            FROM guac_ui_security_policy
            WHERE id = 1
            "#,
        )
        .fetch_optional(&self.db)
        .await?;

        let snap = match row {
            Some(r) => SecurityPolicySnapshot {
                enforce_recording: r.enforce_recording,
                idle_timeout_minutes: r.idle_timeout_minutes,
                require_access_reason: r.require_access_reason,
            },
            None => SecurityPolicySnapshot {
                enforce_recording: true,
                idle_timeout_minutes: 30,
                require_access_reason: true,
            },
        };

        let mut guard = self.policy_cache.write().await;
        *guard = Some((snap, now + Duration::from_secs(10)));
        Ok(snap)
    }

    pub async fn invalidate_policy_cache(&self) {
        let mut guard = self.policy_cache.write().await;
        *guard = None;
    }

    /// Refresh `last_input_ms` for all active tunnels belonging to the user/token.
    pub async fn touch_user_tunnels(&self, token_hash: &str, username: &str) -> usize {
        let guard = self.active_tunnels.read().await;
        let mut count = 0;
        for tracker in guard.values() {
            if tracker.token_hash == token_hash
                || (!username.is_empty() && tracker.username == username)
            {
                tracker.touch();
                count += 1;
            }
        }
        count
    }
}
