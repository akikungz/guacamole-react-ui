use std::{
    collections::HashMap,
    sync::Mutex,
    time::{Duration, Instant},
};

const MAX_MAP_SOFT_LIMIT: usize = 4096;
const MAX_MAP_HARD_LIMIT: usize = 16384;
const AUTH_FAILURE_WINDOW: Duration = Duration::from_secs(15 * 60);
const SCIM_FAILURE_WINDOW: Duration = Duration::from_secs(5 * 60);
const SCIM_LOCKOUT_THRESHOLD: u32 = 15;
const SCIM_LOCKOUT_DURATION: Duration = Duration::from_secs(5 * 60);
const AUDIT_THROTTLE_WINDOW: Duration = Duration::from_secs(60);

struct RateBucket {
    count: u32,
    window_start: Instant,
}

struct FailureBucket {
    count: u32,
    window_start: Instant,
    locked_until: Option<Instant>,
}

struct LimiterState {
    rates: HashMap<String, RateBucket>,
    failures: HashMap<String, FailureBucket>,
    audit_throttles: HashMap<String, Instant>,
}

pub struct RateLimiter {
    lockout_threshold: u32,
    lockout_duration: Duration,
    spray_threshold: u32,
    inner: Mutex<LimiterState>,
}

fn retry_secs_until(now: Instant, deadline: Instant) -> u64 {
    deadline
        .saturating_duration_since(now)
        .as_secs()
        .max(1)
}

fn prune_rate_buckets(map: &mut HashMap<String, RateBucket>, now: Instant, max_idle: Duration) {
    if map.len() > MAX_MAP_SOFT_LIMIT {
        map.retain(|_, v| now.saturating_duration_since(v.window_start) < max_idle);
    }
    if map.len() >= MAX_MAP_HARD_LIMIT {
        if let Some(oldest_key) = map
            .iter()
            .min_by_key(|(_, v)| v.window_start)
            .map(|(k, _)| k.clone())
        {
            map.remove(&oldest_key);
        }
    }
}

fn prune_failure_buckets(map: &mut HashMap<String, FailureBucket>, now: Instant) {
    if map.len() > MAX_MAP_SOFT_LIMIT {
        map.retain(|_, v| {
            let locked = v.locked_until.is_some_and(|until| until > now);
            let recent = now.saturating_duration_since(v.window_start) < AUTH_FAILURE_WINDOW;
            locked || recent
        });
    }
    if map.len() >= MAX_MAP_HARD_LIMIT {
        if let Some(oldest_key) = map
            .iter()
            .min_by_key(|(_, v)| v.window_start)
            .map(|(k, _)| k.clone())
        {
            map.remove(&oldest_key);
        }
    }
}

fn prune_audit_throttles(map: &mut HashMap<String, Instant>, now: Instant) {
    if map.len() > MAX_MAP_SOFT_LIMIT {
        map.retain(|_, ts| now.saturating_duration_since(*ts) < AUDIT_THROTTLE_WINDOW);
    }
    if map.len() >= MAX_MAP_HARD_LIMIT {
        if let Some(oldest_key) = map
            .iter()
            .min_by_key(|(_, ts)| **ts)
            .map(|(k, _)| k.clone())
        {
            map.remove(&oldest_key);
        }
    }
}

fn check_single_lockout(
    map: &HashMap<String, FailureBucket>,
    key: &str,
    now: Instant,
) -> Option<u64> {
    let bucket = map.get(key)?;
    let until = bucket.locked_until?;
    if until > now {
        Some(retry_secs_until(now, until))
    } else {
        None
    }
}

fn record_single_failure(
    map: &mut HashMap<String, FailureBucket>,
    key: String,
    threshold: u32,
    window: Duration,
    lockout_duration: Duration,
    now: Instant,
) -> Option<u64> {
    if threshold == 0 {
        return None;
    }
    let entry = map.entry(key).or_insert(FailureBucket {
        count: 0,
        window_start: now,
        locked_until: None,
    });
    if let Some(until) = entry.locked_until {
        if until <= now {
            entry.count = 0;
            entry.window_start = now;
            entry.locked_until = None;
        }
    }
    if now.saturating_duration_since(entry.window_start) >= window {
        entry.count = 0;
        entry.window_start = now;
    }
    entry.count = entry.count.saturating_add(1);
    if entry.count >= threshold {
        entry.locked_until = Some(now + lockout_duration);
        Some(lockout_duration.as_secs().max(1))
    } else {
        None
    }
}

impl RateLimiter {
    pub fn new(lockout_threshold: u32, lockout_secs: u64) -> Self {
        let spray_threshold = if lockout_threshold == 0 {
            0
        } else {
            lockout_threshold.saturating_mul(4).max(20)
        };
        Self {
            lockout_threshold,
            lockout_duration: Duration::from_secs(lockout_secs.max(1)),
            spray_threshold,
            inner: Mutex::new(LimiterState {
                rates: HashMap::new(),
                failures: HashMap::new(),
                audit_throttles: HashMap::new(),
            }),
        }
    }

    pub fn check_rate(&self, bucket_key: &str, max_requests: u32, window: Duration) -> Result<(), u64> {
        if max_requests == 0 {
            return Ok(());
        }
        let now = Instant::now();
        self.check_rate_at(bucket_key, max_requests, window, now)
    }

    fn check_rate_at(
        &self,
        bucket_key: &str,
        max_requests: u32,
        window: Duration,
        now: Instant,
    ) -> Result<(), u64> {
        if max_requests == 0 {
            return Ok(());
        }
        let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        prune_rate_buckets(&mut state.rates, now, window);

        let entry = state.rates.entry(bucket_key.to_string()).or_insert(RateBucket {
            count: 0,
            window_start: now,
        });
        if now.saturating_duration_since(entry.window_start) >= window {
            entry.count = 0;
            entry.window_start = now;
        }
        if entry.count >= max_requests {
            return Err(retry_secs_until(now, entry.window_start + window));
        }
        entry.count = entry.count.saturating_add(1);
        Ok(())
    }

    pub fn check_auth_lockout(&self, ip: &str, username: Option<&str>) -> Result<(), u64> {
        self.check_auth_lockout_at(ip, username, Instant::now())
    }

    fn check_auth_lockout_at(
        &self,
        ip: &str,
        username: Option<&str>,
        now: Instant,
    ) -> Result<(), u64> {
        if self.lockout_threshold == 0 {
            return Ok(());
        }
        let state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(user) = username.map(str::trim).filter(|s| !s.is_empty()) {
            let key = format!("auth_pair:{ip}:{}", user.to_ascii_lowercase());
            if let Some(retry) = check_single_lockout(&state.failures, &key, now) {
                return Err(retry);
            }
        }
        let ip_key = format!("auth_ip:{ip}");
        if let Some(retry) = check_single_lockout(&state.failures, &ip_key, now) {
            return Err(retry);
        }
        Ok(())
    }

    pub fn record_auth_failure(&self, ip: &str, username: Option<&str>) -> Option<u64> {
        self.record_auth_failure_at(ip, username, Instant::now())
    }

    fn record_auth_failure_at(&self, ip: &str, username: Option<&str>, now: Instant) -> Option<u64> {
        if self.lockout_threshold == 0 {
            return None;
        }
        let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        prune_failure_buckets(&mut state.failures, now);

        let mut locked_secs = None;
        if let Some(user) = username.map(str::trim).filter(|s| !s.is_empty()) {
            let pair_key = format!("auth_pair:{ip}:{}", user.to_ascii_lowercase());
            locked_secs = record_single_failure(
                &mut state.failures,
                pair_key,
                self.lockout_threshold,
                AUTH_FAILURE_WINDOW,
                self.lockout_duration,
                now,
            );
        }
        let ip_key = format!("auth_ip:{ip}");
        let ip_lock = record_single_failure(
            &mut state.failures,
            ip_key,
            self.spray_threshold,
            AUTH_FAILURE_WINDOW,
            self.lockout_duration,
            now,
        );
        locked_secs.or(ip_lock)
    }

    pub fn clear_auth_failures(&self, ip: &str, username: &str) {
        let user = username.trim();
        if user.is_empty() {
            return;
        }
        let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let pair_key = format!("auth_pair:{ip}:{}", user.to_ascii_lowercase());
        state.failures.remove(&pair_key);
    }

    pub fn check_scim_failure_lockout(&self, ip: &str) -> Result<(), u64> {
        let now = Instant::now();
        let state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let key = format!("scim_fail:{ip}");
        if let Some(retry) = check_single_lockout(&state.failures, &key, now) {
            return Err(retry);
        }
        Ok(())
    }

    pub fn record_scim_auth_failure(&self, ip: &str) -> Option<u64> {
        let now = Instant::now();
        let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        prune_failure_buckets(&mut state.failures, now);
        record_single_failure(
            &mut state.failures,
            format!("scim_fail:{ip}"),
            SCIM_LOCKOUT_THRESHOLD,
            SCIM_FAILURE_WINDOW,
            SCIM_LOCKOUT_DURATION,
            now,
        )
    }

    pub fn clear_scim_auth_failures(&self, ip: &str) {
        let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        state.failures.remove(&format!("scim_fail:{ip}"));
    }

    pub fn should_audit_rate_limit(&self, key: &str) -> bool {
        let now = Instant::now();
        let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        prune_audit_throttles(&mut state.audit_throttles, now);
        if let Some(last) = state.audit_throttles.get(key) {
            if now.saturating_duration_since(*last) < AUDIT_THROTTLE_WINDOW {
                return false;
            }
        }
        state.audit_throttles.insert(key.to_string(), now);
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rate_window_allows_limit_blocks_overflow_and_resets() {
        let lim = RateLimiter::new(5, 300);
        let t0 = Instant::now();
        let win = Duration::from_secs(60);

        assert!(lim.check_rate_at("auth:1.2.3.4", 3, win, t0).is_ok());
        assert!(lim.check_rate_at("auth:1.2.3.4", 3, win, t0).is_ok());
        assert!(lim.check_rate_at("auth:1.2.3.4", 3, win, t0).is_ok());
        let err = lim.check_rate_at("auth:1.2.3.4", 3, win, t0).unwrap_err();
        assert!(err >= 1 && err <= 60);

        // Other IPs unaffected
        assert!(lim.check_rate_at("auth:5.6.7.8", 3, win, t0).is_ok());

        // Resets after window expiry
        assert!(lim.check_rate_at("auth:1.2.3.4", 3, win, t0 + win).is_ok());
    }

    #[test]
    fn pair_lockout_isolates_ip_and_clears_on_success() {
        let lim = RateLimiter::new(3, 120);
        let t0 = Instant::now();

        assert!(lim.record_auth_failure_at("10.0.0.1", Some("Alice"), t0).is_none());
        assert!(lim.record_auth_failure_at("10.0.0.1", Some("alice"), t0).is_none());
        assert_eq!(
            lim.record_auth_failure_at("10.0.0.1", Some("ALICE"), t0),
            Some(120)
        );

        assert!(lim.check_auth_lockout_at("10.0.0.1", Some("alice"), t0).is_err());
        // Same username from another IP is NOT locked out
        assert!(lim.check_auth_lockout_at("10.0.0.2", Some("alice"), t0).is_ok());
        // Different username from same IP is NOT locked out yet (spray threshold = 20)
        assert!(lim.check_auth_lockout_at("10.0.0.1", Some("bob"), t0).is_ok());

        // Clearing resets only that (ip, username) pair
        lim.clear_auth_failures("10.0.0.1", "alice");
        assert!(lim.check_auth_lockout_at("10.0.0.1", Some("alice"), t0).is_ok());
    }

    #[test]
    fn ip_spray_lockout_blocks_across_distinct_usernames() {
        let lim = RateLimiter::new(5, 300);
        let t0 = Instant::now();

        // Spray threshold = max(5 * 4, 20) = 20
        for i in 0..19 {
            let user = format!("user-{i}");
            assert!(lim.record_auth_failure_at("203.0.113.99", Some(&user), t0).is_none());
        }
        assert_eq!(
            lim.record_auth_failure_at("203.0.113.99", Some("user-19"), t0),
            Some(300)
        );
        // Even a brand new username from the spraying IP is locked out
        assert!(lim.check_auth_lockout_at("203.0.113.99", Some("admin"), t0).is_err());
        // After lockout window expires, IP is unlocked
        assert!(
            lim.check_auth_lockout_at(
                "203.0.113.99",
                Some("admin"),
                t0 + Duration::from_secs(301)
            )
            .is_ok()
        );
    }

    #[test]
    fn audit_throttle_emits_once_per_window() {
        let lim = RateLimiter::new(5, 300);
        assert!(lim.should_audit_rate_limit("auth:1.1.1.1"));
        assert!(!lim.should_audit_rate_limit("auth:1.1.1.1"));
        assert!(lim.should_audit_rate_limit("auth:2.2.2.2"));
    }
}
