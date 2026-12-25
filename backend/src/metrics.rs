use std::{
    fmt::Write,
    sync::atomic::{AtomicU64, Ordering},
    time::Instant,
};

use axum::{
    extract::State,
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};

use crate::{
    auth::{extract_client_ip, extract_token_header, verify_token_str},
    cluster::list_cluster_active_tunnels,
    error::ApiError,
    rbac::PERM_AUDIT_READ,
    state::AppState,
};

pub struct MetricsRegistry {
    started_at: Instant,
    auth_attempts_total: AtomicU64,
    auth_failures_total: AtomicU64,
    auth_lockouts_total: AtomicU64,
    tunnel_connects_total: AtomicU64,
    tunnel_terminations_total: AtomicU64,
    siem_deliveries_ok_total: AtomicU64,
    siem_deliveries_failed_total: AtomicU64,
    scim_requests_total: AtomicU64,
    audit_events_total: AtomicU64,
}

impl Default for MetricsRegistry {
    fn default() -> Self {
        Self::new()
    }
}

impl MetricsRegistry {
    pub fn new() -> Self {
        Self {
            started_at: Instant::now(),
            auth_attempts_total: AtomicU64::new(0),
            auth_failures_total: AtomicU64::new(0),
            auth_lockouts_total: AtomicU64::new(0),
            tunnel_connects_total: AtomicU64::new(0),
            tunnel_terminations_total: AtomicU64::new(0),
            siem_deliveries_ok_total: AtomicU64::new(0),
            siem_deliveries_failed_total: AtomicU64::new(0),
            scim_requests_total: AtomicU64::new(0),
            audit_events_total: AtomicU64::new(0),
        }
    }

    pub fn inc_auth_attempt(&self) {
        self.auth_attempts_total.fetch_add(1, Ordering::Relaxed);
    }

    pub fn inc_auth_failure(&self) {
        self.auth_failures_total.fetch_add(1, Ordering::Relaxed);
    }

    pub fn inc_auth_lockout(&self) {
        self.auth_lockouts_total.fetch_add(1, Ordering::Relaxed);
    }

    pub fn inc_tunnel_connect(&self) {
        self.tunnel_connects_total.fetch_add(1, Ordering::Relaxed);
    }

    pub fn inc_tunnel_termination(&self) {
        self.tunnel_terminations_total
            .fetch_add(1, Ordering::Relaxed);
    }

    pub fn inc_siem_ok(&self) {
        self.siem_deliveries_ok_total.fetch_add(1, Ordering::Relaxed);
    }

    pub fn inc_siem_failed(&self) {
        self.siem_deliveries_failed_total
            .fetch_add(1, Ordering::Relaxed);
    }

    pub fn inc_scim_request(&self) {
        self.scim_requests_total.fetch_add(1, Ordering::Relaxed);
    }

    pub fn inc_audit_event(&self) {
        self.audit_events_total.fetch_add(1, Ordering::Relaxed);
    }

    #[allow(clippy::too_many_arguments)]
    pub fn render_prometheus(
        &self,
        local_tunnels: usize,
        cluster_tunnels: usize,
        db_pool_connections: u32,
        db_pool_idle: usize,
        db_pool_max: u32,
        auth_cache_entries: usize,
        revoked_tokens_entries: usize,
    ) -> String {
        let uptime_secs = self.started_at.elapsed().as_secs_f64();
        let mut out = String::with_capacity(2048);

        let _ = writeln!(
            out,
            "# HELP bastion_uptime_seconds Seconds since guacamole-custom-api started.\n\
             # TYPE bastion_uptime_seconds gauge\n\
             bastion_uptime_seconds {uptime_secs:.3}"
        );
        let _ = writeln!(
            out,
            "# HELP bastion_active_tunnels_local Active remote tunnels held by this replica.\n\
             # TYPE bastion_active_tunnels_local gauge\n\
             bastion_active_tunnels_local {local_tunnels}"
        );
        let _ = writeln!(
            out,
            "# HELP bastion_active_tunnels_cluster Active remote tunnels recorded across the cluster.\n\
             # TYPE bastion_active_tunnels_cluster gauge\n\
             bastion_active_tunnels_cluster {cluster_tunnels}"
        );
        let _ = writeln!(
            out,
            "# HELP bastion_db_pool_connections Total PostgreSQL pool connections currently open.\n\
             # TYPE bastion_db_pool_connections gauge\n\
             bastion_db_pool_connections {db_pool_connections}"
        );
        let _ = writeln!(
            out,
            "# HELP bastion_db_pool_idle_connections Idle PostgreSQL pool connections.\n\
             # TYPE bastion_db_pool_idle_connections gauge\n\
             bastion_db_pool_idle_connections {db_pool_idle}"
        );
        let _ = writeln!(
            out,
            "# HELP bastion_db_pool_max_connections Configured PostgreSQL pool maximum connections.\n\
             # TYPE bastion_db_pool_max_connections gauge\n\
             bastion_db_pool_max_connections {db_pool_max}"
        );
        let _ = writeln!(
            out,
            "# HELP bastion_auth_cache_entries Cached Guacamole auth token entries.\n\
             # TYPE bastion_auth_cache_entries gauge\n\
             bastion_auth_cache_entries {auth_cache_entries}"
        );
        let _ = writeln!(
            out,
            "# HELP bastion_revoked_tokens_entries Tracked revoked token hashes.\n\
             # TYPE bastion_revoked_tokens_entries gauge\n\
             bastion_revoked_tokens_entries {revoked_tokens_entries}"
        );

        let counters = [
            (
                "bastion_auth_attempts_total",
                "Total interactive and SSO authentication attempts.",
                self.auth_attempts_total.load(Ordering::Relaxed),
            ),
            (
                "bastion_auth_failures_total",
                "Total failed authentication attempts.",
                self.auth_failures_total.load(Ordering::Relaxed),
            ),
            (
                "bastion_auth_lockouts_total",
                "Total authentication lockout triggers.",
                self.auth_lockouts_total.load(Ordering::Relaxed),
            ),
            (
                "bastion_tunnel_connects_total",
                "Total remote session tunnels established.",
                self.tunnel_connects_total.load(Ordering::Relaxed),
            ),
            (
                "bastion_tunnel_terminations_total",
                "Total remote session tunnels terminated by idle timeout or operator.",
                self.tunnel_terminations_total.load(Ordering::Relaxed),
            ),
            (
                "bastion_siem_deliveries_ok_total",
                "Total successful SIEM log sink deliveries.",
                self.siem_deliveries_ok_total.load(Ordering::Relaxed),
            ),
            (
                "bastion_siem_deliveries_failed_total",
                "Total failed SIEM log sink deliveries.",
                self.siem_deliveries_failed_total.load(Ordering::Relaxed),
            ),
            (
                "bastion_scim_requests_total",
                "Total authenticated SCIM 2.0 requests.",
                self.scim_requests_total.load(Ordering::Relaxed),
            ),
            (
                "bastion_audit_events_total",
                "Total audit events recorded by this replica.",
                self.audit_events_total.load(Ordering::Relaxed),
            ),
        ];

        for (name, help, val) in counters {
            let _ = writeln!(out, "# HELP {name} {help}\n# TYPE {name} counter\n{name} {val}");
        }

        out
    }
}

pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    use sha2::{Digest, Sha256};
    let da = Sha256::digest(a);
    let db = Sha256::digest(b);
    let mut diff = 0u8;
    for (x, y) in da.iter().zip(db.iter()) {
        diff |= x ^ y;
    }
    diff == 0 && a.len() == b.len()
}

fn extract_bearer_token(headers: &HeaderMap) -> Option<&str> {
    let raw = headers.get(header::AUTHORIZATION)?.to_str().ok()?.trim();
    let (scheme, token) = raw.split_once(' ')?;
    if scheme.eq_ignore_ascii_case("bearer") {
        let trimmed = token.trim();
        if !trimmed.is_empty() {
            return Some(trimmed);
        }
    }
    None
}

/// GET /custom-api/metrics
/// Protected by either `Authorization: Bearer <METRICS_BEARER_TOKEN>` (constant-time)
/// or a valid `Guacamole-Token` whose user holds `audit.read` (or `ADMINISTER`).
pub async fn prometheus_metrics(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let mut authorized = false;

    if let (Some(expected), Some(provided)) = (
        state.config.metrics_bearer_token.as_deref(),
        extract_bearer_token(&headers),
    ) && constant_time_eq(expected.as_bytes(), provided.as_bytes())
    {
        authorized = true;
    }

    if !authorized
        && let Ok(guac_token) = extract_token_header(&headers)
    {
        let actor_ip = extract_client_ip(&headers);
        let user = verify_token_str(&state, guac_token, &actor_ip).await?;
        if !user.has_permission(PERM_AUDIT_READ) {
            return Err(ApiError::Forbidden(
                "audit.read or Administrator permission is required to scrape metrics.".into(),
            ));
        }
        authorized = true;
    }

    if !authorized {
        return Err(ApiError::Unauthorized(
            "Valid METRICS_BEARER_TOKEN or authorized Guacamole-Token is required.".into(),
        ));
    }

    let local_tunnels = state.active_tunnels.read().await.len();
    let cluster_tunnels = list_cluster_active_tunnels(&state)
        .await
        .len()
        .max(local_tunnels);
    let auth_cache_entries = state.auth_cache.read().await.len();
    let revoked_tokens_entries = state.revoked_tokens.read().await.len();

    let body = state.metrics.render_prometheus(
        local_tunnels,
        cluster_tunnels,
        state.db.size(),
        state.db.num_idle(),
        state.config.db_max_connections,
        auth_cache_entries,
        revoked_tokens_entries,
    );

    Ok((
        StatusCode::OK,
        [
            (
                header::CONTENT_TYPE,
                "text/plain; version=0.0.4; charset=utf-8",
            ),
            (header::CACHE_CONTROL, "no-store"),
        ],
        body,
    )
        .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn constant_time_eq_compares_bytes_accurately() {
        assert!(constant_time_eq(b"secret-token-123", b"secret-token-123"));
        assert!(!constant_time_eq(b"secret-token-123", b"secret-token-124"));
        assert!(!constant_time_eq(b"short", b"longer"));
    }

    #[test]
    fn renders_prometheus_exposition_format() {
        let reg = MetricsRegistry::new();
        reg.inc_auth_attempt();
        reg.inc_auth_failure();
        reg.inc_tunnel_connect();
        reg.inc_siem_ok();
        let text = reg.render_prometheus(2, 5, 6, 4, 25, 10, 3);
        assert!(text.contains("bastion_active_tunnels_local 2"));
        assert!(text.contains("bastion_active_tunnels_cluster 5"));
        assert!(text.contains("bastion_db_pool_max_connections 25"));
        assert!(text.contains("bastion_auth_attempts_total 1"));
        assert!(text.contains("bastion_auth_failures_total 1"));
        assert!(text.contains("bastion_tunnel_connects_total 1"));
        assert!(text.contains("bastion_siem_deliveries_ok_total 1"));
    }
}
