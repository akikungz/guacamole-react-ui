use std::time::{Duration, Instant};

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
}

/// Axum extractor for any valid Guacamole user.
#[derive(Debug, Clone)]
pub struct AuthUser(pub AuthenticatedUser);

/// Axum extractor requiring Guacamole system ADMINISTER permission.
#[derive(Debug, Clone)]
pub struct AdminUser(pub AuthenticatedUser);

/// Axum extractor requiring ADMINISTER, Auditor group membership, or SOC Operator group membership
/// (strictly for read-only audit, session history, and recording playback routes).
#[derive(Debug, Clone)]
pub struct AuditorUser(pub AuthenticatedUser);

/// Axum extractor requiring ADMINISTER or SOC Operator group membership
/// (for monitoring and force-disconnecting active sessions).
#[derive(Debug, Clone)]
pub struct SocOperatorUser(pub AuthenticatedUser);

/// Axum extractor requiring ADMINISTER or CREATE_CONNECTION permission.
#[derive(Debug, Clone)]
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

/// Extract the originating client IP from X-Forwarded-For / X-Real-IP headers.
pub fn extract_client_ip(headers: &HeaderMap) -> String {
    if let Some(xff) = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok()) {
        if let Some(first) = xff.split(',').map(str::trim).find(|s| !s.is_empty()) {
            return first.chars().take(64).collect();
        }
    }
    if let Some(xri) = headers.get("x-real-ip").and_then(|v| v.to_str().ok()) {
        let trimmed = xri.trim();
        if !trimmed.is_empty() {
            return trimmed.chars().take(64).collect();
        }
    }
    String::new()
}

pub async fn evict_cached_token(state: &AppState, token: &str) {
    let token_hash = hash_token(token);
    {
        let mut cache = state.auth_cache.write().await;
        cache.remove(&token_hash);
    }
    crate::cluster::broadcast_token_evict(state, &token_hash).await;
}

pub async fn verify_token_str(state: &AppState, token: &str) -> Result<AuthenticatedUser, ApiError> {
    let now = Instant::now();
    let token_hash = hash_token(token);
    {
        let cache = state.auth_cache.read().await;
        if let Some(entry) = cache.get(&token_hash) {
            if entry.expires_at > now {
                return Ok(entry.user.clone());
            }
        }
    }

    // Re-validate the Guacamole token against Apache Guacamole's /api/tokens endpoint.
    let token_url = format!("{}/api/tokens", state.config.guacamole_url);
    let resp = state
        .http
        .post(&token_url)
        .form(&[("token", token)])
        .send()
        .await
        .map_err(|e| ApiError::UpstreamAuth(e.to_string()))?;

    if !resp.status().is_success() {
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

    // Check effective system permissions across the user's primary / available data sources.
    let mut is_admin = false;
    let mut can_manage_templates = false;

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
            {
                if perm_resp.status().is_success() {
                    if let Ok(perms) = perm_resp.json::<GuacPermissionsResponse>().await {
                        if perms.system_permissions.iter().any(|p| p == "ADMINISTER") {
                            is_admin = true;
                            can_manage_templates = true;
                            break;
                        }
                        if perms
                            .system_permissions
                            .iter()
                            .any(|p| p == "CREATE_CONNECTION")
                        {
                            can_manage_templates = true;
                        }
                    }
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

    let (auditor_groups, soc_operator_groups) = match state.get_security_policy().await {
        Ok(policy) => (policy.auditor_groups, policy.soc_operator_groups),
        Err(err) => {
            tracing::warn!(error = %err, "Failed to load dynamic RBAC groups from policy; falling back to config defaults");
            (
                state.config.auditor_groups.clone(),
                state.config.soc_operator_groups.clone(),
            )
        }
    };

    let in_auditor_group = groups
        .iter()
        .any(|g| auditor_groups.iter().any(|ag| g.eq_ignore_ascii_case(ag)));
    let in_soc_group = groups
        .iter()
        .any(|g| soc_operator_groups.iter().any(|sg| g.eq_ignore_ascii_case(sg)));
    let is_soc_operator = is_admin || in_soc_group;
    let is_auditor = is_admin || in_auditor_group || in_soc_group;

    let user = AuthenticatedUser {
        username,
        data_source: auth.data_source,
        is_admin,
        is_auditor,
        is_soc_operator,
        can_manage_templates,
        is_anonymous,
        groups,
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
        let user = verify_token_str(state, token).await?;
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
