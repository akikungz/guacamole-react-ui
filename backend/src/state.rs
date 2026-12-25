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

use crate::{
    auth::AuthenticatedUser,
    config::Config,
    error::ApiResult,
    models::default_allowed_protocols,
    routes::log_sinks::CachedLogSink,
};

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

#[derive(Debug, Clone)]
pub struct SecurityPolicySnapshot {
    pub enforce_recording: bool,
    pub idle_timeout_minutes: i16,
    pub require_access_reason: bool,
    pub allowed_protocols: Vec<String>,
    pub audit_retention_days: i16,
    #[allow(dead_code)]
    pub auditor_groups: Vec<String>,
    #[allow(dead_code)]
    pub soc_operator_groups: Vec<String>,
    pub enforce_sso_for_non_admins: bool,
}

#[derive(FromRow)]
struct PolicyRow {
    enforce_recording: bool,
    idle_timeout_minutes: i16,
    require_access_reason: bool,
    allowed_protocols: Vec<String>,
    audit_retention_days: i16,
    auditor_groups: Vec<String>,
    soc_operator_groups: Vec<String>,
    enforce_sso_for_non_admins: bool,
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

pub type SinksCache = Arc<RwLock<Option<(Vec<CachedLogSink>, Instant)>>>;

#[derive(Clone)]
pub struct AppState {
    pub instance_id: String,
    pub db: PgPool,
    pub http: Client,
    pub proxy_http: Client,
    pub config: Arc<Config>,
    pub auth_cache: Arc<RwLock<HashMap<String, CachedAuth>>>,
    pub revoked_tokens: Arc<RwLock<HashMap<String, Instant>>>,
    pub policy_cache: Arc<RwLock<Option<(SecurityPolicySnapshot, Instant)>>>,
    pub sinks_cache: SinksCache,
    pub active_tunnels: Arc<RwLock<HashMap<String, Arc<ActiveTunnelTracker>>>>,
    pub rate_limiter: Arc<crate::ratelimit::RateLimiter>,
    pub sink_semaphore: Arc<tokio::sync::Semaphore>,
    pub metrics: Arc<crate::metrics::MetricsRegistry>,
}

impl AppState {
    pub fn new(db: PgPool, config: Config) -> Self {
        let rate_limiter = Arc::new(crate::ratelimit::RateLimiter::new(
            config.auth_lockout_threshold,
            config.auth_lockout_secs,
        ));
        let instance_id = std::env::var("HOSTNAME")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("api-{}", Uuid::new_v4()));
        let http = match crate::tls::build_reqwest_client(&config, None, Duration::from_secs(10)) {
            Ok(client) => client,
            Err(err) => {
                tracing::warn!(
                    error = %err,
                    "Failed to initialize HTTP client with custom CA bundle; falling back to default roots"
                );
                Client::builder()
                    .timeout(Duration::from_secs(10))
                    .build()
                    .expect("failed to build reqwest client")
            }
        };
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
            revoked_tokens: Arc::new(RwLock::new(HashMap::new())),
            policy_cache: Arc::new(RwLock::new(None)),
            sinks_cache: Arc::new(RwLock::new(None)),
            active_tunnels: Arc::new(RwLock::new(HashMap::new())),
            rate_limiter,
            sink_semaphore: Arc::new(tokio::sync::Semaphore::new(32)),
            metrics: Arc::new(crate::metrics::MetricsRegistry::new()),
        }
    }

    /// Fetch the effective security policy with a short 10s cache. Fails closed on DB error.
    pub async fn get_security_policy(&self) -> ApiResult<SecurityPolicySnapshot> {
        let now = Instant::now();
        {
            let guard = self.policy_cache.read().await;
            if let Some((snap, expires_at)) = &*guard
                && *expires_at > now {
                    return Ok(snap.clone());
                }
        }

        let row: Option<PolicyRow> = sqlx::query_as(
            r#"
            SELECT enforce_recording, idle_timeout_minutes, require_access_reason,
                   allowed_protocols, audit_retention_days, auditor_groups,
                   soc_operator_groups, enforce_sso_for_non_admins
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
                allowed_protocols: if r.allowed_protocols.is_empty() {
                    default_allowed_protocols()
                } else {
                    r.allowed_protocols
                },
                audit_retention_days: r.audit_retention_days.max(90),
                auditor_groups: r.auditor_groups,
                soc_operator_groups: r.soc_operator_groups,
                enforce_sso_for_non_admins: r.enforce_sso_for_non_admins,
            },
            None => SecurityPolicySnapshot {
                enforce_recording: true,
                idle_timeout_minutes: 30,
                require_access_reason: true,
                allowed_protocols: default_allowed_protocols(),
                audit_retention_days: self.config.audit_retention_days.max(90) as i16,
                auditor_groups: self.config.auditor_groups.clone(),
                soc_operator_groups: self.config.soc_operator_groups.clone(),
                enforce_sso_for_non_admins: false,
            },
        };

        let mut guard = self.policy_cache.write().await;
        *guard = Some((snap.clone(), now + Duration::from_secs(10)));
        Ok(snap)
    }

    pub async fn invalidate_policy_cache(&self) {
        {
            let mut guard = self.policy_cache.write().await;
            *guard = None;
        }
        // Clear auth cache so RBAC group changes take effect immediately.
        let mut auth = self.auth_cache.write().await;
        auth.clear();
    }

    pub async fn invalidate_sinks_cache(&self) {
        let mut guard = self.sinks_cache.write().await;
        *guard = None;
    }

    pub async fn is_token_revoked(&self, token_hash: &str) -> bool {
        let now = Instant::now();
        let guard = self.revoked_tokens.read().await;
        guard.get(token_hash).is_some_and(|exp| *exp > now)
    }

    pub async fn mark_token_revoked(&self, token_hash: String, ttl: Duration) {
        let now = Instant::now();
        let mut guard = self.revoked_tokens.write().await;
        if guard.len() > 2048 {
            guard.retain(|_, exp| *exp > now);
        }
        if guard.len() >= 8192
            && let Some(oldest_key) = guard
                .iter()
                .min_by_key(|(_, exp)| **exp)
                .map(|(k, _)| k.clone())
            {
                guard.remove(&oldest_key);
            }
        guard.insert(token_hash, now + ttl);
    }

    pub async fn evict_and_revoke_user_tokens(&self, username: &str, ttl: Duration) -> usize {
        let hashes: Vec<String> = {
            let mut auth = self.auth_cache.write().await;
            let matched: Vec<String> = auth
                .iter()
                .filter(|(_, v)| v.user.username.eq_ignore_ascii_case(username))
                .map(|(k, _)| k.clone())
                .collect();
            for h in &matched {
                auth.remove(h);
            }
            matched
        };
        let count = hashes.len();
        if count > 0 {
            let now = Instant::now();
            let mut rev = self.revoked_tokens.write().await;
            if rev.len() > 2048 {
                rev.retain(|_, exp| *exp > now);
            }
            for h in hashes {
                if rev.len() >= 8192
                    && let Some(oldest_key) = rev
                        .iter()
                        .min_by_key(|(_, exp)| **exp)
                        .map(|(k, _)| k.clone())
                    {
                        rev.remove(&oldest_key);
                    }
                rev.insert(h, now + ttl);
            }
        }
        count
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn evicts_and_revokes_matching_user_tokens_case_insensitively() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap();
        rt.block_on(async {
            let cfg = Config::from_env();
            let pool = sqlx::postgres::PgPoolOptions::new()
                .connect_lazy_with(cfg.pg_options.clone());
            let state = AppState::new(pool, cfg);
            let exp = Instant::now() + Duration::from_secs(30);
            {
                let mut cache = state.auth_cache.write().await;
                cache.insert(
                    "tok-alice".into(),
                    CachedAuth {
                        user: AuthenticatedUser {
                            username: "Alice".into(),
                            data_source: "postgresql".into(),
                            is_admin: false,
                            is_auditor: false,
                            is_soc_operator: false,
                            can_manage_templates: false,
                            is_anonymous: false,
                            groups: vec![],
                            roles: vec![],
                            permissions: vec![],
                        },
                        expires_at: exp,
                    },
                );
                cache.insert(
                    "tok-bob".into(),
                    CachedAuth {
                        user: AuthenticatedUser {
                            username: "Bob".into(),
                            data_source: "postgresql".into(),
                            is_admin: false,
                            is_auditor: false,
                            is_soc_operator: false,
                            can_manage_templates: false,
                            is_anonymous: false,
                            groups: vec![],
                            roles: vec![],
                            permissions: vec![],
                        },
                        expires_at: exp,
                    },
                );
            }

            let evicted = state
                .evict_and_revoke_user_tokens("alice", Duration::from_secs(60))
                .await;
            assert_eq!(evicted, 1);
            assert!(state.is_token_revoked("tok-alice").await);
            assert!(!state.is_token_revoked("tok-bob").await);
            assert!(!state.auth_cache.read().await.contains_key("tok-alice"));
            assert!(state.auth_cache.read().await.contains_key("tok-bob"));
        });
    }
}
