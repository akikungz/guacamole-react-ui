use std::{
    net::IpAddr,
    time::{Duration, Instant},
};

use axum::{
    extract::FromRequestParts,
    http::{HeaderMap, request::Parts},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::{
    error::ApiError,
    state::{AppState, CachedAuth},
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthenticatedUser {
    pub username: String,
    pub data_source: String,
    pub is_admin: bool,
    pub is_auditor: bool,
    pub is_soc_operator: bool,
    pub can_manage_templates: bool,
    pub is_anonymous: bool,
    pub groups: Vec<String>,
    pub roles: Vec<String>,
    pub permissions: Vec<String>,
}

impl AuthenticatedUser {
    pub fn has_permission(&self, perm: &str) -> bool {
        self.is_admin || self.permissions.iter().any(|p| p == perm)
    }

    pub fn has_any_permission(&self, perms: &[&str]) -> bool {
        self.is_admin || perms.iter().any(|perm| self.permissions.iter().any(|p| p == *perm))
    }
}

/// Axum extractor for any valid Guacamole user.
#[derive(Debug, Clone)]
pub struct AuthUser(pub AuthenticatedUser);

/// Axum extractor requiring Guacamole system ADMINISTER permission.
#[derive(Debug, Clone)]
#[allow(dead_code)]
pub struct AdminUser(pub AuthenticatedUser);

/// Axum extractor requiring ADMINISTER, Auditor group membership, or SOC Operator group membership
/// (strictly for read-only audit, session history, and recording playback routes).
#[derive(Debug, Clone)]
#[allow(dead_code)]
pub struct AuditorUser(pub AuthenticatedUser);

/// Axum extractor requiring ADMINISTER or SOC Operator group membership
/// (for monitoring and force-disconnecting active sessions).
#[derive(Debug, Clone)]
#[allow(dead_code)]
pub struct SocOperatorUser(pub AuthenticatedUser);

/// Axum extractor requiring ADMINISTER or CREATE_CONNECTION permission.
#[derive(Debug, Clone)]
#[allow(dead_code)]
pub struct TemplateEditorUser(pub AuthenticatedUser);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GuacTokenResponse {
    #[serde(default)]
    username: Option<String>,
    data_source: String,
    #[serde(default)]
    available_data_sources: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GuacPermissionsResponse {
    #[serde(default)]
    system_permissions: Vec<String>,
}

/// Compute a stable lowercase SHA-256 hex digest of an auth token (never store raw tokens).
pub fn hash_token(token: &str) -> String {
    let digest = Sha256::digest(token.as_bytes());
    let mut out = String::with_capacity(digest.len() * 2);
    for b in digest {
        use std::fmt::Write;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

fn is_internal_or_loopback_ip(raw: &str) -> bool {
    let trimmed = raw.trim();
    let Ok(ip) = trimmed.parse::<IpAddr>() else {
        return false;
    };
    match ip {
        IpAddr::V4(v4) => {
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
        }
        IpAddr::V6(v6) => {
            v6.is_loopback()
                || v6.is_unspecified()
                || (v6.segments()[0] & 0xfe00) == 0xfc00
                || (v6.segments()[0] & 0xffc0) == 0xfe80
        }
    }
}

/// Extract the originating client IP from X-Real-IP / X-Forwarded-For headers.
///
/// Prefers `X-Real-IP` (set authoritatively by Nginx after unwrapping trusted proxy hops
/// with `real_ip_recursive on`). If `X-Real-IP` is still internal/loopback while
/// `X-Forwarded-For` carries a public client IP, falls back to the rightmost non-internal
/// hop; if all hops are private/LAN (e.g., intranet behind K8s pod CIDR), picks the leftmost.
pub fn extract_client_ip(headers: &HeaderMap) -> String {
    let xri = headers
        .get("x-real-ip")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let xff_hops: Vec<&str> = headers
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
        .map(|v| v.split(',').map(str::trim).filter(|s| !s.is_empty()).collect())
        .unwrap_or_default();

    let xff_public = xff_hops.iter().rev().copied().find(|ip| !is_internal_or_loopback_ip(ip));

    if let Some(real_ip) = xri
        && (!is_internal_or_loopback_ip(real_ip) || xff_public.is_none()) {
            return real_ip.chars().take(64).collect();
        }
    if let Some(pub_ip) = xff_public {
        return pub_ip.chars().take(64).collect();
    }
    if let Some(first) = xff_hops.first() {
        return first.chars().take(64).collect();
    }
    String::new()
}

pub async fn is_user_disabled_in_db(db: &sqlx::PgPool, username: &str) -> Result<bool, sqlx::Error> {
    let disabled: Option<bool> = sqlx::query_scalar(
        r#"
        SELECT u.disabled
        FROM guacamole_entity e
        JOIN guacamole_user u ON u.entity_id = e.entity_id
        WHERE e.type = 'USER' AND LOWER(e.name) = LOWER($1)
        LIMIT 1
        "#,
    )
    .bind(username)
    .fetch_optional(db)
    .await?;
    Ok(disabled == Some(true))
}

pub async fn is_user_disabled_or_deleted_in_db(
    db: &sqlx::PgPool,
    username: &str,
) -> Result<bool, sqlx::Error> {
    let disabled: Option<bool> = sqlx::query_scalar(
        r#"
        SELECT u.disabled
        FROM guacamole_entity e
        JOIN guacamole_user u ON u.entity_id = e.entity_id
        WHERE e.type = 'USER' AND LOWER(e.name) = LOWER($1)
        LIMIT 1
        "#,
    )
    .bind(username)
    .fetch_optional(db)
    .await?;
    Ok(!matches!(disabled, Some(false)))
}

pub async fn evict_cached_token(state: &AppState, token: &str) {
    let token_hash = hash_token(token);
    {
        let mut cache = state.auth_cache.write().await;
        cache.remove(&token_hash);
    }
    state
        .mark_token_revoked(token_hash.clone(), Duration::from_secs(65 * 60))
        .await;
    crate::cluster::broadcast_token_evict(state, &token_hash).await;
}

pub async fn verify_token_str(
    state: &AppState,
    token: &str,
    actor_ip: &str,
) -> Result<AuthenticatedUser, ApiError> {
    let now = Instant::now();
    let token_hash = hash_token(token);
    if state.is_token_revoked(&token_hash).await {
        let revoke_url = format!("{}/api/tokens/{token}", state.config.guacamole_url);
        let http = state.http.clone();
        tokio::spawn(async move {
            let _ = http.delete(&revoke_url).send().await;
        });
        return Err(ApiError::AccountDisabled(
            "Session token has been revoked or account is disabled.".into(),
        ));
    }
    {
        let cache = state.auth_cache.read().await;
        if let Some(entry) = cache.get(&token_hash)
            && entry.expires_at > now {
                return Ok(entry.user.clone());
            }
    }

    // Re-validate the Guacamole token against Apache Guacamole's /api/tokens endpoint.
    let token_url = format!("{}/api/tokens", state.config.guacamole_url);
    let mut req = state.http.post(&token_url).form(&[("token", token)]);
    if !actor_ip.is_empty() {
        req = req.header("x-forwarded-for", actor_ip);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| ApiError::UpstreamAuth(e.to_string()))?;

    if !resp.status().is_success() {
        let status = resp.status();
        if status == reqwest::StatusCode::FORBIDDEN
            || status == reqwest::StatusCode::UNAUTHORIZED
        {
            state
                .mark_token_revoked(token_hash, Duration::from_secs(60))
                .await;
            let revoke_url = format!("{}/api/tokens/{token}", state.config.guacamole_url);
            let http = state.http.clone();
            tokio::spawn(async move {
                let _ = http.delete(&revoke_url).send().await;
            });
        }
        return Err(ApiError::Unauthorized(
            "Invalid or expired Guacamole authentication token.".into(),
        ));
    }

    let auth: GuacTokenResponse = resp
        .json()
        .await
        .map_err(|e| ApiError::UpstreamAuth(format!("Malformed token response: {e}")))?;

    let raw_username = auth.username.unwrap_or_default();
    let is_anonymous = raw_username.trim().is_empty();
    let username = if is_anonymous {
        "anonymous-share".to_string()
    } else {
        raw_username
    };

    if !is_anonymous {
        let blocked = if auth.data_source == state.config.connection_data_source {
            is_user_disabled_or_deleted_in_db(&state.db, &username).await
        } else {
            is_user_disabled_in_db(&state.db, &username).await
        };
        if matches!(blocked, Ok(true)) {
            let revoke_url = format!("{}/api/tokens/{token}", state.config.guacamole_url);
            let http = state.http.clone();
            tokio::spawn(async move {
                let _ = http.delete(&revoke_url).send().await;
            });
            evict_cached_token(state, token).await;
            return Err(ApiError::AccountDisabled(
                "This user account has been disabled or removed.".into(),
            ));
        }
    }

    // Check effective system permissions across the user's primary / available data sources.
    let mut is_admin = false;
    let mut guac_system_perms: Vec<String> = Vec::new();

    if !is_anonymous {
        let mut sources = vec![auth.data_source.clone()];
        for ds in auth.available_data_sources {
            if !ds.ends_with("-shared") && !sources.contains(&ds) {
                sources.push(ds);
            }
        }

        for ds in sources {
            let perm_url = format!(
                "{}/api/session/data/{}/self/effectivePermissions",
                state.config.guacamole_url, ds
            );
            if let Ok(perm_resp) = state
                .http
                .get(&perm_url)
                .header("Guacamole-Token", token)
                .send()
                .await
                && perm_resp.status().is_success()
                    && let Ok(perms) = perm_resp.json::<GuacPermissionsResponse>().await {
                        if perms.system_permissions.iter().any(|p| p == "ADMINISTER") {
                            is_admin = true;
                        }
                        for p in perms.system_permissions {
                            if !guac_system_perms.contains(&p) {
                                guac_system_perms.push(p);
                            }
                        }
                        if is_admin {
                            break;
                        }
                    }
        }
    }

    // Resolve effective Guacamole user groups (direct + nested) directly from PostgreSQL.
    // Works for both local PostgreSQL users and LDAP/OIDC users mapped to PostgreSQL groups.
    let groups = if is_anonymous {
        Vec::new()
    } else {
        fetch_user_effective_groups(&state.db, &username).await
    };

    let (roles, permissions) = if is_anonymous {
        (Vec::new(), Vec::new())
    } else {
        crate::rbac::resolve_user_rbac(
            &state.db,
            &username,
            &groups,
            is_admin,
            &guac_system_perms,
        )
        .await
    };

    let is_admin = is_admin
        || permissions
            .iter()
            .any(|p| p == crate::rbac::PERM_SYSTEM_ADMINISTER);
    let has_perm = |perm: &str| is_admin || permissions.iter().any(|p| p == perm);
    let is_soc_operator = is_admin
        || has_perm(crate::rbac::PERM_SESSIONS_VIEW)
        || has_perm(crate::rbac::PERM_SESSIONS_TERMINATE);
    let is_auditor = is_admin
        || has_perm(crate::rbac::PERM_AUDIT_READ)
        || has_perm(crate::rbac::PERM_HISTORY_READ);
    let can_manage_templates = is_admin || has_perm(crate::rbac::PERM_TEMPLATES_MANAGE);

    let user = AuthenticatedUser {
        username,
        data_source: auth.data_source,
        is_admin,
        is_auditor,
        is_soc_operator,
        can_manage_templates,
        is_anonymous,
        groups,
        roles,
        permissions,
    };

    let ttl = Duration::from_secs(state.config.auth_cache_ttl_secs);
    let mut cache = state.auth_cache.write().await;
    // Periodically prune expired entries to keep memory bounded.
    if cache.len() > 256 {
        cache.retain(|_, v| v.expires_at > now);
    }
    cache.insert(
        token_hash,
        CachedAuth {
            user: user.clone(),
            expires_at: now + ttl,
        },
    );

    Ok(user)
}

async fn fetch_user_effective_groups(db: &sqlx::PgPool, username: &str) -> Vec<String> {
    let rows: Result<Vec<(String,)>, sqlx::Error> = sqlx::query_as(
        r#"
        WITH RECURSIVE group_tree AS (
            SELECT g.user_group_id, ge.entity_id, ge.name
            FROM guacamole_entity ue
            JOIN guacamole_user_group_member m
              ON m.member_entity_id = ue.entity_id
            JOIN guacamole_user_group g
              ON g.user_group_id = m.user_group_id
            JOIN guacamole_entity ge
              ON ge.entity_id = g.entity_id
            WHERE ue.type = 'USER'
              AND LOWER(ue.name) = LOWER($1)
              AND g.disabled = FALSE
            UNION
            SELECT pg.user_group_id, pge.entity_id, pge.name
            FROM group_tree gt
            JOIN guacamole_user_group_member pm
              ON pm.member_entity_id = gt.entity_id
            JOIN guacamole_user_group pg
              ON pg.user_group_id = pm.user_group_id
            JOIN guacamole_entity pge
              ON pge.entity_id = pg.entity_id
            WHERE pg.disabled = FALSE
        )
        SELECT DISTINCT name FROM group_tree ORDER BY name
        "#,
    )
    .bind(username)
    .fetch_all(db)
    .await;

    match rows {
        Ok(list) => list.into_iter().map(|(name,)| name).collect(),
        Err(err) => {
            tracing::warn!(error = %err, username = %username, "Unable to query user group memberships");
            Vec::new()
        }
    }
}

pub fn extract_token_header(headers: &HeaderMap) -> Result<&str, ApiError> {
    headers
        .get("Guacamole-Token")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ApiError::Unauthorized("Missing Guacamole-Token header.".into()))
}

fn extract_token(parts: &Parts) -> Result<&str, ApiError> {
    extract_token_header(&parts.headers)
}

impl FromRequestParts<AppState> for AuthUser {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let token = extract_token(parts)?;
        let actor_ip = extract_client_ip(&parts.headers);
        let user = verify_token_str(state, token, &actor_ip).await?;
        Ok(AuthUser(user))
    }
}

impl FromRequestParts<AppState> for AdminUser {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let AuthUser(user) = AuthUser::from_request_parts(parts, state).await?;
        if !user.is_admin {
            return Err(ApiError::Forbidden(
                "Administrator permission is required for this action.".into(),
            ));
        }
        Ok(AdminUser(user))
    }
}

impl FromRequestParts<AppState> for AuditorUser {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let AuthUser(user) = AuthUser::from_request_parts(parts, state).await?;
        if !user.is_auditor {
            return Err(ApiError::Forbidden(
                "Auditor, SOC Operator, or Administrator permission is required for this action."
                    .into(),
            ));
        }
        Ok(AuditorUser(user))
    }
}

impl FromRequestParts<AppState> for SocOperatorUser {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let AuthUser(user) = AuthUser::from_request_parts(parts, state).await?;
        if !user.is_soc_operator {
            return Err(ApiError::Forbidden(
                "SOC Operator or Administrator permission is required for this action.".into(),
            ));
        }
        Ok(SocOperatorUser(user))
    }
}

impl FromRequestParts<AppState> for TemplateEditorUser {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let AuthUser(user) = AuthUser::from_request_parts(parts, state).await?;
        if !user.can_manage_templates {
            return Err(ApiError::Forbidden(
                "Connection creation or administrator permission is required for this action."
                    .into(),
            ));
        }
        Ok(TemplateEditorUser(user))
    }
}

macro_rules! define_perm_extractor {
    ($name:ident, [$($perm:expr),+ $(,)?], $msg:expr) => {
        #[derive(Debug, Clone)]
        pub struct $name(pub AuthenticatedUser);

        impl FromRequestParts<AppState> for $name {
            type Rejection = ApiError;

            async fn from_request_parts(
                parts: &mut Parts,
                state: &AppState,
            ) -> Result<Self, Self::Rejection> {
                let AuthUser(user) = AuthUser::from_request_parts(parts, state).await?;
                if !user.has_any_permission(&[$($perm),+]) {
                    return Err(ApiError::Forbidden($msg.into()));
                }
                Ok($name(user))
            }
        }
    };
}

define_perm_extractor!(
    AuditReadUser,
    [crate::rbac::PERM_AUDIT_READ],
    "audit.read or Administrator permission is required for this action."
);
define_perm_extractor!(
    AuditExportUser,
    [crate::rbac::PERM_AUDIT_EXPORT],
    "audit.export or Administrator permission is required for this action."
);
define_perm_extractor!(
    HistoryReadUser,
    [crate::rbac::PERM_HISTORY_READ],
    "history.read or Administrator permission is required for this action."
);
define_perm_extractor!(
    RecordingsPlayUser,
    [crate::rbac::PERM_RECORDINGS_PLAY],
    "recordings.play or Administrator permission is required for this action."
);
define_perm_extractor!(
    RecordingsManageUser,
    [crate::rbac::PERM_RECORDINGS_MANAGE],
    "recordings.manage or Administrator permission is required for this action."
);
define_perm_extractor!(
    RecordingStorageReadUser,
    [
        crate::rbac::PERM_AUDIT_READ,
        crate::rbac::PERM_SECURITY_MANAGE,
        crate::rbac::PERM_RECORDINGS_MANAGE,
    ],
    "audit.read, security.manage, recordings.manage, or Administrator permission is required."
);
define_perm_extractor!(
    SessionsViewUser,
    [
        crate::rbac::PERM_SESSIONS_VIEW,
        crate::rbac::PERM_SESSIONS_TERMINATE,
    ],
    "sessions.view, sessions.terminate, or Administrator permission is required."
);
define_perm_extractor!(
    SessionsTerminateUser,
    [crate::rbac::PERM_SESSIONS_TERMINATE],
    "sessions.terminate or Administrator permission is required for this action."
);
define_perm_extractor!(
    VaultManageUser,
    [crate::rbac::PERM_VAULT_MANAGE],
    "vault.manage or Administrator permission is required for this action."
);
define_perm_extractor!(
    TemplatesManageUser,
    [crate::rbac::PERM_TEMPLATES_MANAGE],
    "templates.manage or Administrator permission is required for this action."
);
define_perm_extractor!(
    SiemManageUser,
    [crate::rbac::PERM_SIEM_MANAGE],
    "siem.manage or Administrator permission is required for this action."
);
define_perm_extractor!(
    SecurityManageUser,
    [crate::rbac::PERM_SECURITY_MANAGE],
    "security.manage or Administrator permission is required for this action."
);
define_perm_extractor!(
    IdentityManageUser,
    [crate::rbac::PERM_IDENTITY_MANAGE],
    "identity.manage or Administrator permission is required for this action."
);
define_perm_extractor!(
    BrandingManageUser,
    [crate::rbac::PERM_BRANDING_MANAGE],
    "branding.manage or Administrator permission is required for this action."
);
define_perm_extractor!(
    RolesManageUser,
    [crate::rbac::PERM_ROLES_MANAGE],
    "roles.manage or Administrator permission is required for this action."
);

#[cfg(test)]
mod tests {
    use super::extract_client_ip;
    use axum::http::{HeaderMap, HeaderValue};

    #[test]
    fn extracts_real_client_ip_across_proxy_hops() {
        let mut h1 = HeaderMap::new();
        h1.insert("x-real-ip", HeaderValue::from_static("203.0.113.10"));
        h1.insert("x-forwarded-for", HeaderValue::from_static("10.42.1.0, 203.0.113.10"));
        assert_eq!(extract_client_ip(&h1), "203.0.113.10");

        // Internal X-Real-IP with public client in XFF -> picks rightmost public hop
        let mut h2 = HeaderMap::new();
        h2.insert("x-real-ip", HeaderValue::from_static("10.42.1.0"));
        h2.insert("x-forwarded-for", HeaderValue::from_static("198.51.100.1, 203.0.113.42, 10.42.1.0"));
        assert_eq!(extract_client_ip(&h2), "203.0.113.42");

        // All private / LAN hops -> picks leftmost corporate LAN client
        let mut h3 = HeaderMap::new();
        h3.insert("x-forwarded-for", HeaderValue::from_static("192.168.10.5, 10.42.1.0"));
        assert_eq!(extract_client_ip(&h3), "192.168.10.5");

        // No headers -> empty string
        let h4 = HeaderMap::new();
        assert_eq!(extract_client_ip(&h4), "");
    }
}
