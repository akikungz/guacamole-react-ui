use std::{
    collections::{HashMap, HashSet},
    time::Duration,
};

use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
};
use chrono::{DateTime, Utc};
use ldap3::{LdapConnAsync, LdapConnSettings, Scope, SearchEntry};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{FromRow, Postgres, Transaction};
use uuid::Uuid;

use crate::{
    auth::{AdminUser, extract_client_ip},
    error::{ApiError, ApiResult},
    routes::{
        audit::record_audit_event,
        credentials::{decrypt_secret, encrypt_secret},
    },
    state::AppState,
};

const MAX_SYNC_PAGES: usize = 20;
const MAX_LDAP_ENTRIES: i32 = 2000;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct IdentityProviderConfig {
    // Shared / Authentik / OIDC
    #[serde(default)]
    pub base_url: String,
    #[serde(default)]
    pub issuer_url: String,
    #[serde(default)]
    pub jwks_url: String,
    #[serde(default)]
    pub client_id: String,
    #[serde(default)]
    pub redirect_uri: String,
    #[serde(default)]
    pub username_claim: String,
    #[serde(default)]
    pub groups_claim: String,
    // LDAP / Active Directory
    #[serde(default)]
    pub hostname: String,
    #[serde(default)]
    pub port: Option<u16>,
    #[serde(default)]
    pub encryption_method: String, // "ssl" | "starttls" | "none"
    #[serde(default)]
    pub user_base_dn: String,
    #[serde(default)]
    pub group_base_dn: String,
    #[serde(default)]
    pub bind_dn: String,
    #[serde(default)]
    pub username_attribute: String,
    #[serde(default)]
    pub group_name_attribute: String,
    #[serde(default)]
    pub member_attribute: String,
    #[serde(default)]
    pub user_search_filter: String,
    #[serde(default)]
    pub group_search_filter: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IdentityProviderDto {
    pub id: String,
    pub name: String,
    pub provider_type: String,
    pub enabled: bool,
    pub description: String,
    pub config: IdentityProviderConfig,
    pub has_secret: bool,
    pub sync_interval_minutes: i16,
    pub last_sync_at: Option<DateTime<Utc>>,
    pub last_sync_status: Option<String>,
    pub last_sync_summary: String,
    pub synced_users_count: i32,
    pub synced_groups_count: i32,
    pub created_by: Option<String>,
    pub updated_by: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertIdentityProviderRequest {
    pub name: String,
    pub provider_type: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub config: IdentityProviderConfig,
    #[serde(default)]
    pub secret: Option<String>,
    #[serde(default)]
    pub clear_secret: bool,
    #[serde(default)]
    pub sync_interval_minutes: i16,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IdentityStatusResponse {
    pub auditor_groups: Vec<String>,
    pub soc_operator_groups: Vec<String>,
    pub providers_count: i64,
    pub enabled_providers_count: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderTestResponse {
    pub ok: bool,
    pub message: String,
    pub details: Value,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderSyncResponse {
    pub ok: bool,
    pub message: String,
    pub users_created: usize,
    pub users_updated: usize,
    pub groups_created: usize,
    pub memberships_added: usize,
    pub total_users_seen: usize,
    pub total_groups_seen: usize,
}

#[derive(FromRow)]
struct ProviderRow {
    id: String,
    name: String,
    provider_type: String,
    enabled: bool,
    description: String,
    config: Value,
    secret_encrypted: String,
    sync_interval_minutes: i16,
    last_sync_at: Option<DateTime<Utc>>,
    last_sync_status: Option<String>,
    last_sync_summary: String,
    synced_users_count: i32,
    synced_groups_count: i32,
    created_by: Option<String>,
    updated_by: Option<String>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

impl From<ProviderRow> for IdentityProviderDto {
    fn from(r: ProviderRow) -> Self {
        let config: IdentityProviderConfig = serde_json::from_value(r.config).unwrap_or_default();
        Self {
            id: r.id,
            name: r.name,
            provider_type: r.provider_type,
            enabled: r.enabled,
            description: r.description,
            config,
            has_secret: !r.secret_encrypted.is_empty(),
            sync_interval_minutes: r.sync_interval_minutes,
            last_sync_at: r.last_sync_at,
            last_sync_status: r.last_sync_status,
            last_sync_summary: r.last_sync_summary,
            synced_users_count: r.synced_users_count,
            synced_groups_count: r.synced_groups_count,
            created_by: r.created_by,
            updated_by: r.updated_by,
            created_at: r.created_at,
            updated_at: r.updated_at,
        }
    }
}

struct SyncedUserRecord {
    username: String,
    full_name: Option<String>,
    email: Option<String>,
    disabled: bool,
    groups: Vec<String>,
}

fn normalize_url(raw: &str) -> String {
    raw.trim().trim_end_matches('/').to_string()
}

fn validate_provider_request(req: &UpsertIdentityProviderRequest) -> ApiResult<()> {
    let name = req.name.trim();
    if name.is_empty() || name.len() > 120 {
        return Err(ApiError::BadRequest(
            "Provider name is required (max 120 characters).".into(),
        ));
    }
    match req.provider_type.as_str() {
        "authentik" => {
            if req.config.base_url.trim().is_empty() {
                return Err(ApiError::BadRequest(
                    "Authentik Base URL is required (e.g. http://authentik-server:9000).".into(),
                ));
            }
            let url = req.config.base_url.trim();
            if !url.starts_with("http://") && !url.starts_with("https://") {
                return Err(ApiError::BadRequest(
                    "Authentik Base URL must start with http:// or https://.".into(),
                ));
            }
        }
        "oidc" => {
            if req.config.issuer_url.trim().is_empty() {
                return Err(ApiError::BadRequest(
                    "OIDC Issuer URL is required.".into(),
                ));
            }
            let url = req.config.issuer_url.trim();
            if !url.starts_with("http://") && !url.starts_with("https://") {
                return Err(ApiError::BadRequest(
                    "OIDC Issuer URL must start with http:// or https://.".into(),
                ));
            }
        }
        "ldap" => {
            if req.config.hostname.trim().is_empty() {
                return Err(ApiError::BadRequest("LDAP hostname is required.".into()));
            }
            if req.config.user_base_dn.trim().is_empty() {
                return Err(ApiError::BadRequest(
                    "LDAP User Base DN is required (e.g. ou=users,dc=corp,dc=local).".into(),
                ));
            }
            let enc = req.config.encryption_method.trim().to_ascii_lowercase();
            if !enc.is_empty() && !matches!(enc.as_str(), "ssl" | "starttls" | "none") {
                return Err(ApiError::BadRequest(
                    "LDAP encryption method must be ssl, starttls, or none.".into(),
                ));
            }
        }
        _ => {
            return Err(ApiError::BadRequest(
                "Provider type must be authentik, ldap, or oidc.".into(),
            ));
        }
    }
    if !(0..=1440).contains(&req.sync_interval_minutes) {
        return Err(ApiError::BadRequest(
            "syncIntervalMinutes must be between 0 and 1440.".into(),
        ));
    }
    Ok(())
}

/// GET /custom-api/identity/status (admin only)
pub async fn get_identity_status(
    State(state): State<AppState>,
    AdminUser(_user): AdminUser,
) -> ApiResult<Json<IdentityStatusResponse>> {
    let counts: (i64, i64) = sqlx::query_as(
        r#"
        SELECT COUNT(*)::bigint,
               COUNT(*) FILTER (WHERE enabled)::bigint
        FROM guac_ui_identity_providers
        "#,
    )
    .fetch_one(&state.db)
    .await?;

    let (auditor_groups, soc_operator_groups) = match state.get_security_policy().await {
        Ok(p) => (p.auditor_groups, p.soc_operator_groups),
        Err(_) => (
            state.config.auditor_groups.clone(),
            state.config.soc_operator_groups.clone(),
        ),
    };

    Ok(Json(IdentityStatusResponse {
        auditor_groups,
        soc_operator_groups,
        providers_count: counts.0,
        enabled_providers_count: counts.1,
    }))
}

/// GET /custom-api/identity/providers (admin only)
pub async fn list_providers(
    State(state): State<AppState>,
    AdminUser(_user): AdminUser,
) -> ApiResult<Json<Vec<IdentityProviderDto>>> {
    let rows: Vec<ProviderRow> = sqlx::query_as(
        r#"
        SELECT id, name, provider_type, enabled, description, config, secret_encrypted,
               sync_interval_minutes, last_sync_at, last_sync_status, last_sync_summary,
               synced_users_count, synced_groups_count,
               created_by, updated_by, created_at, updated_at
        FROM guac_ui_identity_providers
        ORDER BY updated_at DESC, name ASC
        "#,
    )
    .fetch_all(&state.db)
    .await?;

    Ok(Json(rows.into_iter().map(Into::into).collect()))
}

/// POST /custom-api/identity/providers (admin only)
pub async fn create_provider(
    State(state): State<AppState>,
    headers: HeaderMap,
    AdminUser(user): AdminUser,
    Json(payload): Json<UpsertIdentityProviderRequest>,
) -> ApiResult<(StatusCode, Json<IdentityProviderDto>)> {
    validate_provider_request(&payload)?;

    let id = format!("idp-{}", Uuid::new_v4().simple());
    let secret_plain = payload.secret.unwrap_or_default();
    let secret_encrypted = encrypt_secret(&state.config.vault_key, secret_plain.trim())?;
    let config_json = serde_json::to_value(&payload.config)
        .map_err(|e| ApiError::BadRequest(format!("Invalid provider config: {e}")))?;

    let row: ProviderRow = sqlx::query_as(
        r#"
        INSERT INTO guac_ui_identity_providers (
            id, name, provider_type, enabled, description, config, secret_encrypted,
            sync_interval_minutes, created_by, updated_by, created_at, updated_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9, NOW(), NOW())
        RETURNING id, name, provider_type, enabled, description, config, secret_encrypted,
                  sync_interval_minutes, last_sync_at, last_sync_status, last_sync_summary,
                  synced_users_count, synced_groups_count,
                  created_by, updated_by, created_at, updated_at
        "#,
    )
    .bind(&id)
    .bind(payload.name.trim())
    .bind(payload.provider_type.trim())
    .bind(payload.enabled)
    .bind(payload.description.trim())
    .bind(&config_json)
    .bind(&secret_encrypted)
    .bind(payload.sync_interval_minutes)
    .bind(&user.username)
    .fetch_one(&state.db)
    .await?;

    let _ = record_audit_event(
        &state,
        "IDENTITY_PROVIDER_CREATED",
        &user.username,
        &extract_client_ip(&headers),
        "identity_provider",
        &row.name,
        "",
        json!({ "id": row.id, "providerType": row.provider_type, "enabled": row.enabled }),
    )
    .await;

    Ok((StatusCode::CREATED, Json(row.into())))
}

/// PUT /custom-api/identity/providers/{id} (admin only)
pub async fn update_provider(
    State(state): State<AppState>,
    headers: HeaderMap,
    AdminUser(user): AdminUser,
    Path(id): Path<String>,
    Json(payload): Json<UpsertIdentityProviderRequest>,
) -> ApiResult<Json<IdentityProviderDto>> {
    validate_provider_request(&payload)?;

    let existing: Option<ProviderRow> = sqlx::query_as(
        r#"
        SELECT id, name, provider_type, enabled, description, config, secret_encrypted,
               sync_interval_minutes, last_sync_at, last_sync_status, last_sync_summary,
               synced_users_count, synced_groups_count,
               created_by, updated_by, created_at, updated_at
        FROM guac_ui_identity_providers
        WHERE id = $1
        "#,
    )
    .bind(&id)
    .fetch_optional(&state.db)
    .await?;

    let existing = existing
        .ok_or_else(|| ApiError::NotFound(format!("Identity provider '{id}' not found.")))?;

    let secret_encrypted = if payload.clear_secret {
        String::new()
    } else if let Some(raw) = payload.secret.as_deref() {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            existing.secret_encrypted
        } else {
            encrypt_secret(&state.config.vault_key, trimmed)?
        }
    } else {
        existing.secret_encrypted
    };

    let config_json = serde_json::to_value(&payload.config)
        .map_err(|e| ApiError::BadRequest(format!("Invalid provider config: {e}")))?;

    let row: ProviderRow = sqlx::query_as(
        r#"
        UPDATE guac_ui_identity_providers
        SET name = $2,
            provider_type = $3,
            enabled = $4,
            description = $5,
            config = $6,
            secret_encrypted = $7,
            sync_interval_minutes = $8,
            updated_by = $9,
            updated_at = NOW()
        WHERE id = $1
        RETURNING id, name, provider_type, enabled, description, config, secret_encrypted,
                  sync_interval_minutes, last_sync_at, last_sync_status, last_sync_summary,
                  synced_users_count, synced_groups_count,
                  created_by, updated_by, created_at, updated_at
        "#,
    )
    .bind(&id)
    .bind(payload.name.trim())
    .bind(payload.provider_type.trim())
    .bind(payload.enabled)
    .bind(payload.description.trim())
    .bind(&config_json)
    .bind(&secret_encrypted)
    .bind(payload.sync_interval_minutes)
    .bind(&user.username)
    .fetch_one(&state.db)
    .await?;

    let _ = record_audit_event(
        &state,
        "IDENTITY_PROVIDER_UPDATED",
        &user.username,
        &extract_client_ip(&headers),
        "identity_provider",
        &row.name,
        "",
        json!({ "id": row.id, "providerType": row.provider_type, "enabled": row.enabled }),
    )
    .await;

    Ok(Json(row.into()))
}

/// DELETE /custom-api/identity/providers/{id} (admin only)
pub async fn delete_provider(
    State(state): State<AppState>,
    headers: HeaderMap,
    AdminUser(user): AdminUser,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    let deleted: Option<(String, String)> = sqlx::query_as(
        "DELETE FROM guac_ui_identity_providers WHERE id = $1 RETURNING name, provider_type",
    )
    .bind(&id)
    .fetch_optional(&state.db)
    .await?;

    let (name, provider_type) = deleted
        .ok_or_else(|| ApiError::NotFound(format!("Identity provider '{id}' not found.")))?;

    let _ = record_audit_event(
        &state,
        "IDENTITY_PROVIDER_DELETED",
        &user.username,
        &extract_client_ip(&headers),
        "identity_provider",
        &name,
        "",
        json!({ "id": id, "providerType": provider_type }),
    )
    .await;

    Ok(StatusCode::NO_CONTENT)
}

async fn load_provider_with_secret(
    state: &AppState,
    id: &str,
) -> ApiResult<(ProviderRow, IdentityProviderConfig, String)> {
    let row: ProviderRow = sqlx::query_as(
        r#"
        SELECT id, name, provider_type, enabled, description, config, secret_encrypted,
               sync_interval_minutes, last_sync_at, last_sync_status, last_sync_summary,
               synced_users_count, synced_groups_count,
               created_by, updated_by, created_at, updated_at
        FROM guac_ui_identity_providers
        WHERE id = $1
        "#,
    )
    .bind(id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| ApiError::NotFound(format!("Identity provider '{id}' not found.")))?;

    let config: IdentityProviderConfig = serde_json::from_value(row.config.clone())
        .map_err(|e| ApiError::Internal(format!("Corrupted provider config: {e}")))?;
    let secret = decrypt_secret(&state.config.vault_key, &row.secret_encrypted)?;
    Ok((row, config, secret))
}

/// POST /custom-api/identity/providers/{id}/test (admin only)
pub async fn test_provider(
    State(state): State<AppState>,
    AdminUser(_user): AdminUser,
    Path(id): Path<String>,
) -> ApiResult<Json<ProviderTestResponse>> {
    let (row, cfg, secret) = load_provider_with_secret(&state, &id).await?;

    let result = match row.provider_type.as_str() {
        "authentik" => test_authentik(&state, &cfg, &secret).await,
        "oidc" => test_oidc(&state, &cfg).await,
        "ldap" => test_ldap(&cfg, &secret).await,
        other => Ok(ProviderTestResponse {
            ok: false,
            message: format!("Unsupported provider type '{other}'."),
            details: json!({}),
        }),
    }?;

    Ok(Json(result))
}

async fn test_authentik(
    state: &AppState,
    cfg: &IdentityProviderConfig,
    token: &str,
) -> ApiResult<ProviderTestResponse> {
    let base = normalize_url(&cfg.base_url);
    let url = format!("{base}/api/v3/core/users/?page_size=1");

    let mut req = state.http.get(&url).timeout(Duration::from_secs(10));
    if !token.trim().is_empty() {
        req = req.bearer_auth(token.trim());
    }

    match req.send().await {
        Ok(resp) if resp.status().is_success() => {
            let body: Value = resp.json().await.unwrap_or_default();
            let total_users = body
                .pointer("/pagination/count")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            Ok(ProviderTestResponse {
                ok: true,
                message: format!("Connected to Authentik API ({total_users} users found)."),
                details: json!({ "endpoint": url, "totalUsers": total_users }),
            })
        }
        Ok(resp) => {
            let status = resp.status();
            let msg = if status == reqwest::StatusCode::UNAUTHORIZED
                || status == reqwest::StatusCode::FORBIDDEN
            {
                "Authentik API reachable, but API token is missing or unauthorized.".to_string()
            } else {
                format!("Authentik API returned HTTP {status}.")
            };
            Ok(ProviderTestResponse {
                ok: false,
                message: msg,
                details: json!({ "endpoint": url, "status": status.as_u16() }),
            })
        }
        Err(err) => Ok(ProviderTestResponse {
            ok: false,
            message: format!("Failed to reach Authentik API: {err}"),
            details: json!({ "endpoint": url }),
        }),
    }
}

async fn test_oidc(state: &AppState, cfg: &IdentityProviderConfig) -> ApiResult<ProviderTestResponse> {
    let issuer = normalize_url(&cfg.issuer_url);
    let discovery_url = format!("{issuer}/.well-known/openid-configuration");

    match state
        .http
        .get(&discovery_url)
        .timeout(Duration::from_secs(10))
        .send()
        .await
    {
        Ok(resp) if resp.status().is_success() => {
            let doc: Value = resp.json().await.unwrap_or_default();
            let jwks_uri = doc
                .get("jwks_uri")
                .and_then(Value::as_str)
                .unwrap_or(&cfg.jwks_url)
                .to_string();
            let mut key_count = 0usize;
            if !jwks_uri.is_empty() {
                if let Ok(jwks_resp) = state.http.get(&jwks_uri).timeout(Duration::from_secs(10)).send().await {
                    if let Ok(jwks_doc) = jwks_resp.json::<Value>().await {
                        key_count = jwks_doc
                            .get("keys")
                            .and_then(Value::as_array)
                            .map(Vec::len)
                            .unwrap_or(0);
                    }
                }
            }
            Ok(ProviderTestResponse {
                ok: true,
                message: format!("OIDC discovery OK (issuer reachable, {key_count} JWKS key(s))."),
                details: json!({
                    "discoveryUrl": discovery_url,
                    "issuer": doc.get("issuer").and_then(Value::as_str).unwrap_or(&issuer),
                    "authorizationEndpoint": doc.get("authorization_endpoint"),
                    "jwksUri": jwks_uri,
                    "jwksKeyCount": key_count,
                }),
            })
        }
        Ok(resp) => Ok(ProviderTestResponse {
            ok: false,
            message: format!("OIDC discovery returned HTTP {}.", resp.status()),
            details: json!({ "discoveryUrl": discovery_url, "status": resp.status().as_u16() }),
        }),
        Err(err) => Ok(ProviderTestResponse {
            ok: false,
            message: format!("Failed to reach OIDC discovery endpoint: {err}"),
            details: json!({ "discoveryUrl": discovery_url }),
        }),
    }
}

pub(crate) fn build_ldap_url(cfg: &IdentityProviderConfig) -> (String, bool) {
    let enc = cfg.encryption_method.trim().to_ascii_lowercase();
    let use_ssl = enc == "ssl" || (enc.is_empty() && cfg.port.unwrap_or(636) == 636);
    let use_starttls = enc == "starttls";
    let default_port = if use_ssl { 636 } else { 389 };
    let port = cfg.port.unwrap_or(default_port);
    let scheme = if use_ssl { "ldaps" } else { "ldap" };
    (format!("{scheme}://{}:{}", cfg.hostname.trim(), port), use_starttls)
}

async fn test_ldap(cfg: &IdentityProviderConfig, bind_password: &str) -> ApiResult<ProviderTestResponse> {
    let (url, use_starttls) = build_ldap_url(cfg);
    let settings = LdapConnSettings::new()
        .set_conn_timeout(Duration::from_secs(8))
        .set_starttls(use_starttls);

    let (conn, mut ldap) = match LdapConnAsync::with_settings(settings, &url).await {
        Ok(pair) => pair,
        Err(err) => {
            return Ok(ProviderTestResponse {
                ok: false,
                message: format!("Failed to connect to LDAP server {url}: {err}"),
                details: json!({ "url": url }),
            });
        }
    };
    ldap3::drive!(conn);

    if !cfg.bind_dn.trim().is_empty() {
        if let Err(err) = ldap.simple_bind(cfg.bind_dn.trim(), bind_password).await {
            let _ = ldap.unbind().await;
            return Ok(ProviderTestResponse {
                ok: false,
                message: format!("LDAP bind failed: {err}"),
                details: json!({ "url": url, "bindDn": cfg.bind_dn }),
            });
        }
    }

    let filter = if cfg.user_search_filter.trim().is_empty() {
        "(objectClass=person)"
    } else {
        cfg.user_search_filter.trim()
    };
    let username_attr = if cfg.username_attribute.trim().is_empty() {
        "uid"
    } else {
        cfg.username_attribute.trim()
    };

    match ldap
        .search(
            cfg.user_base_dn.trim(),
            Scope::Subtree,
            filter,
            vec![username_attr],
        )
        .await
    {
        Ok(search_res) => {
            let count = search_res.0.len();
            let _ = ldap.unbind().await;
            Ok(ProviderTestResponse {
                ok: true,
                message: format!("LDAP connection & search OK ({count} user(s) matched)."),
                details: json!({
                    "url": url,
                    "userBaseDn": cfg.user_base_dn,
                    "matchedUsers": count,
                }),
            })
        }
        Err(err) => {
            let _ = ldap.unbind().await;
            Ok(ProviderTestResponse {
                ok: false,
                message: format!("LDAP connected, but search failed: {err}"),
                details: json!({ "url": url, "userBaseDn": cfg.user_base_dn }),
            })
        }
    }
}

/// POST /custom-api/identity/providers/{id}/sync (admin only)
pub async fn sync_provider(
    State(state): State<AppState>,
    headers: HeaderMap,
    AdminUser(user): AdminUser,
    Path(id): Path<String>,
) -> ApiResult<Json<ProviderSyncResponse>> {
    let (row, cfg, secret) = load_provider_with_secret(&state, &id).await?;

    let sync_result = match row.provider_type.as_str() {
        "authentik" => fetch_authentik_directory(&state, &cfg, &secret).await,
        "ldap" => fetch_ldap_directory(&cfg, &secret).await,
        "oidc" => {
            return Err(ApiError::BadRequest(
                "Plain OpenID Connect does not expose a directory listing API. Use Just-in-Time provisioning on first login, or configure an Authentik API / LDAP provider to pre-sync users and groups."
                    .into(),
            ));
        }
        other => {
            return Err(ApiError::BadRequest(format!(
                "Unsupported provider type '{other}'."
            )));
        }
    };

    let (users, groups) = match sync_result {
        Ok(data) => data,
        Err(err_msg) => {
            let _ = sqlx::query(
                r#"
                UPDATE guac_ui_identity_providers
                SET last_sync_at = NOW(),
                    last_sync_status = 'error',
                    last_sync_summary = $2,
                    updated_at = NOW()
                WHERE id = $1
                "#,
            )
            .bind(&id)
            .bind(&err_msg)
            .execute(&state.db)
            .await;

            return Ok(Json(ProviderSyncResponse {
                ok: false,
                message: err_msg,
                users_created: 0,
                users_updated: 0,
                groups_created: 0,
                memberships_added: 0,
                total_users_seen: 0,
                total_groups_seen: 0,
            }));
        }
    };

    let total_users_seen = users.len();
    let total_groups_seen = groups.len();

    let mut tx: Transaction<'_, Postgres> = state.db.begin().await?;
    let mut groups_created = 0usize;
    let mut group_entity_ids: HashMap<String, i32> = HashMap::new();
    let mut group_ids: HashMap<String, i32> = HashMap::new();

    for group_name in &groups {
        let trimmed = group_name.trim();
        if trimmed.is_empty() || trimmed.len() > 128 {
            continue;
        }
        let (entity_id, group_id, created) = upsert_guac_group(&mut tx, trimmed).await?;
        if created {
            groups_created += 1;
        }
        group_entity_ids.insert(trimmed.to_ascii_lowercase(), entity_id);
        group_ids.insert(trimmed.to_ascii_lowercase(), group_id);
    }

    let mut users_created = 0usize;
    let mut users_updated = 0usize;
    let mut memberships_added = 0usize;

    for u in &users {
        let username = u.username.trim();
        if username.is_empty() || username.len() > 128 {
            continue;
        }
        let (entity_id, created) = upsert_guac_user(
            &mut tx,
            username,
            u.full_name.as_deref(),
            u.email.as_deref(),
            u.disabled,
        )
        .await?;
        if created {
            users_created += 1;
        } else {
            users_updated += 1;
        }

        for g_name in &u.groups {
            let trimmed_g = g_name.trim();
            if trimmed_g.is_empty() || trimmed_g.len() > 128 {
                continue;
            }
            let key = trimmed_g.to_ascii_lowercase();
            let group_id = if let Some(&gid) = group_ids.get(&key) {
                gid
            } else {
                let (geid, gid, g_created) = upsert_guac_group(&mut tx, trimmed_g).await?;
                if g_created {
                    groups_created += 1;
                }
                group_entity_ids.insert(key.clone(), geid);
                group_ids.insert(key, gid);
                gid
            };

            let res = sqlx::query(
                r#"
                INSERT INTO guacamole_user_group_member (user_group_id, member_entity_id)
                VALUES ($1, $2)
                ON CONFLICT (user_group_id, member_entity_id) DO NOTHING
                "#,
            )
            .bind(group_id)
            .bind(entity_id)
            .execute(&mut *tx)
            .await?;
            memberships_added += res.rows_affected() as usize;
        }
    }

    let summary = format!(
        "Synced {total_users_seen} user(s) (+{users_created} new, {users_updated} updated) and {total_groups_seen} group(s) (+{groups_created} new, +{memberships_added} memberships)."
    );

    sqlx::query(
        r#"
        UPDATE guac_ui_identity_providers
        SET last_sync_at = NOW(),
            last_sync_status = 'ok',
            last_sync_summary = $2,
            synced_users_count = $3,
            synced_groups_count = $4,
            updated_by = $5,
            updated_at = NOW()
        WHERE id = $1
        "#,
    )
    .bind(&id)
    .bind(&summary)
    .bind(total_users_seen as i32)
    .bind(total_groups_seen as i32)
    .bind(&user.username)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    let _ = record_audit_event(
        &state,
        "IDENTITY_DIRECTORY_SYNCED",
        &user.username,
        &extract_client_ip(&headers),
        "identity_provider",
        &row.name,
        "",
        json!({
            "id": row.id,
            "providerType": row.provider_type,
            "usersCreated": users_created,
            "usersUpdated": users_updated,
            "groupsCreated": groups_created,
            "membershipsAdded": memberships_added,
            "totalUsers": total_users_seen,
            "totalGroups": total_groups_seen,
        }),
    )
    .await;

    Ok(Json(ProviderSyncResponse {
        ok: true,
        message: summary,
        users_created,
        users_updated,
        groups_created,
        memberships_added,
        total_users_seen,
        total_groups_seen,
    }))
}

pub(crate) async fn upsert_guac_membership(
    tx: &mut Transaction<'_, Postgres>,
    group_id: i32,
    entity_id: i32,
) -> ApiResult<bool> {
    let res = sqlx::query(
        r#"
        INSERT INTO guacamole_user_group_member (user_group_id, member_entity_id)
        VALUES ($1, $2)
        ON CONFLICT (user_group_id, member_entity_id) DO NOTHING
        "#,
    )
    .bind(group_id)
    .bind(entity_id)
    .execute(&mut **tx)
    .await?;
    Ok(res.rows_affected() > 0)
}

pub(crate) async fn upsert_guac_group(
    tx: &mut Transaction<'_, Postgres>,
    name: &str,
) -> ApiResult<(i32, i32, bool)> {
    let existing: Option<(i32, i32)> = sqlx::query_as(
        r#"
        SELECT e.entity_id, g.user_group_id
        FROM guacamole_entity e
        LEFT JOIN guacamole_user_group g ON g.entity_id = e.entity_id
        WHERE e.type = 'USER_GROUP' AND e.name = $1
        "#,
    )
    .bind(name)
    .fetch_optional(&mut **tx)
    .await?;

    if let Some((entity_id, group_id)) = existing {
        return Ok((entity_id, group_id, false));
    }

    let entity_id: i32 = sqlx::query_scalar(
        r#"
        INSERT INTO guacamole_entity (name, type)
        VALUES ($1, 'USER_GROUP')
        ON CONFLICT (type, name) DO UPDATE SET name = EXCLUDED.name
        RETURNING entity_id
        "#,
    )
    .bind(name)
    .fetch_one(&mut **tx)
    .await?;

    let group_id: i32 = sqlx::query_scalar(
        r#"
        INSERT INTO guacamole_user_group (entity_id, disabled)
        VALUES ($1, FALSE)
        ON CONFLICT (entity_id) DO UPDATE SET entity_id = EXCLUDED.entity_id
        RETURNING user_group_id
        "#,
    )
    .bind(entity_id)
    .fetch_one(&mut **tx)
    .await?;

    Ok((entity_id, group_id, true))
}

pub(crate) async fn upsert_guac_user(
    tx: &mut Transaction<'_, Postgres>,
    username: &str,
    full_name: Option<&str>,
    email: Option<&str>,
    disabled: bool,
) -> ApiResult<(i32, bool)> {
    let existing: Option<i32> = sqlx::query_scalar(
        r#"
        SELECT e.entity_id
        FROM guacamole_entity e
        JOIN guacamole_user u ON u.entity_id = e.entity_id
        WHERE e.type = 'USER' AND e.name = $1
        "#,
    )
    .bind(username)
    .fetch_optional(&mut **tx)
    .await?;

    if let Some(entity_id) = existing {
        // Update profile metadata without overwriting existing local passwords or permissions.
        sqlx::query(
            r#"
            UPDATE guacamole_user
            SET full_name = COALESCE(NULLIF($2, ''), full_name),
                email_address = COALESCE(NULLIF($3, ''), email_address),
                disabled = $4
            WHERE entity_id = $1
            "#,
        )
        .bind(entity_id)
        .bind(full_name.unwrap_or(""))
        .bind(email.unwrap_or(""))
        .bind(disabled)
        .execute(&mut **tx)
        .await?;
        return Ok((entity_id, false));
    }

    let entity_id: i32 = sqlx::query_scalar(
        r#"
        INSERT INTO guacamole_entity (name, type)
        VALUES ($1, 'USER')
        ON CONFLICT (type, name) DO UPDATE SET name = EXCLUDED.name
        RETURNING entity_id
        "#,
    )
    .bind(username)
    .fetch_one(&mut **tx)
    .await?;

    // Assign an unguessable random SHA-256 hash + salt so SSO/LDAP-synced accounts
    // cannot be signed into with a blank/default local password.
    let salt_uuid = Uuid::new_v4();
    let pw_uuid = Uuid::new_v4();
    let mut salt = [0u8; 32];
    salt[..16].copy_from_slice(salt_uuid.as_bytes());
    salt[16..].copy_from_slice(pw_uuid.as_bytes());
    let mut hasher = Sha256::new();
    hasher.update(Uuid::new_v4().as_bytes());
    hasher.update(salt);
    let hash: Vec<u8> = hasher.finalize().to_vec();

    sqlx::query(
        r#"
        INSERT INTO guacamole_user (
            entity_id, password_hash, password_salt, password_date,
            disabled, full_name, email_address
        )
        VALUES ($1, $2, $3, NOW(), $4, NULLIF($5, ''), NULLIF($6, ''))
        ON CONFLICT (entity_id) DO NOTHING
        "#,
    )
    .bind(entity_id)
    .bind(&hash)
    .bind(&salt[..])
    .bind(disabled)
    .bind(full_name.unwrap_or(""))
    .bind(email.unwrap_or(""))
    .execute(&mut **tx)
    .await?;

    Ok((entity_id, true))
}

async fn fetch_authentik_directory(
    state: &AppState,
    cfg: &IdentityProviderConfig,
    token: &str,
) -> Result<(Vec<SyncedUserRecord>, Vec<String>), String> {
    if token.trim().is_empty() {
        return Err("Authentik API token is required to sync users and groups.".to_string());
    }
    let base = normalize_url(&cfg.base_url);

    // 1. Fetch groups (pk -> name)
    let mut group_names_by_pk: HashMap<String, String> = HashMap::new();
    let mut all_groups: HashSet<String> = HashSet::new();
    for page in 1..=MAX_SYNC_PAGES {
        let url = format!("{base}/api/v3/core/groups/?page_size=200&page={page}");
        let resp = state
            .http
            .get(&url)
            .bearer_auth(token.trim())
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(|e| format!("Failed to fetch Authentik groups: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("Authentik groups API returned HTTP {}.", resp.status()));
        }
        let body: Value = resp
            .json()
            .await
            .map_err(|e| format!("Invalid Authentik groups response: {e}"))?;
        if let Some(results) = body.get("results").and_then(Value::as_array) {
            for g in results {
                let name = g.get("name").and_then(Value::as_str).unwrap_or("").trim();
                let pk = g.get("pk").and_then(Value::as_str).unwrap_or("").trim();
                if !name.is_empty() {
                    all_groups.insert(name.to_string());
                    if !pk.is_empty() {
                        group_names_by_pk.insert(pk.to_string(), name.to_string());
                    }
                }
            }
        }
        let has_next = body
            .pointer("/pagination/next")
            .and_then(Value::as_u64)
            .is_some();
        if !has_next {
            break;
        }
    }

    // 2. Fetch users
    let mut users: Vec<SyncedUserRecord> = Vec::new();
    for page in 1..=MAX_SYNC_PAGES {
        let url = format!("{base}/api/v3/core/users/?page_size=200&page={page}");
        let resp = state
            .http
            .get(&url)
            .bearer_auth(token.trim())
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(|e| format!("Failed to fetch Authentik users: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("Authentik users API returned HTTP {}.", resp.status()));
        }
        let body: Value = resp
            .json()
            .await
            .map_err(|e| format!("Invalid Authentik users response: {e}"))?;
        if let Some(results) = body.get("results").and_then(Value::as_array) {
            for u in results {
                let username = u.get("username").and_then(Value::as_str).unwrap_or("").trim();
                if username.is_empty() {
                    continue;
                }
                let full_name = u
                    .get("name")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                let email = u
                    .get("email")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                let is_active = u.get("is_active").and_then(Value::as_bool).unwrap_or(true);

                let mut user_groups: Vec<String> = Vec::new();
                if let Some(g_objs) = u.get("groups_obj").and_then(Value::as_array) {
                    for go in g_objs {
                        if let Some(gn) = go.get("name").and_then(Value::as_str) {
                            let trimmed = gn.trim();
                            if !trimmed.is_empty() {
                                user_groups.push(trimmed.to_string());
                            }
                        }
                    }
                } else if let Some(g_pks) = u.get("groups").and_then(Value::as_array) {
                    for pk_val in g_pks {
                        if let Some(pk) = pk_val.as_str() {
                            if let Some(name) = group_names_by_pk.get(pk) {
                                user_groups.push(name.clone());
                            }
                        }
                    }
                }

                users.push(SyncedUserRecord {
                    username: username.to_string(),
                    full_name,
                    email,
                    disabled: !is_active,
                    groups: user_groups,
                });
            }
        }
        let has_next = body
            .pointer("/pagination/next")
            .and_then(Value::as_u64)
            .is_some();
        if !has_next {
            break;
        }
    }

    let mut groups_vec: Vec<String> = all_groups.into_iter().collect();
    groups_vec.sort();
    Ok((users, groups_vec))
}

async fn fetch_ldap_directory(
    cfg: &IdentityProviderConfig,
    bind_password: &str,
) -> Result<(Vec<SyncedUserRecord>, Vec<String>), String> {
    let (url, use_starttls) = build_ldap_url(cfg);
    let settings = LdapConnSettings::new()
        .set_conn_timeout(Duration::from_secs(10))
        .set_starttls(use_starttls);

    let (conn, mut ldap) = LdapConnAsync::with_settings(settings, &url)
        .await
        .map_err(|e| format!("Failed to connect to LDAP {url}: {e}"))?;
    ldap3::drive!(conn);

    if !cfg.bind_dn.trim().is_empty() {
        ldap.simple_bind(cfg.bind_dn.trim(), bind_password)
            .await
            .map_err(|e| format!("LDAP bind failed: {e}"))?
            .success()
            .map_err(|e| format!("LDAP bind rejected: {e}"))?;
    }

    let username_attr = if cfg.username_attribute.trim().is_empty() {
        "uid"
    } else {
        cfg.username_attribute.trim()
    };
    let group_name_attr = if cfg.group_name_attribute.trim().is_empty() {
        "cn"
    } else {
        cfg.group_name_attribute.trim()
    };
    let member_attr = if cfg.member_attribute.trim().is_empty() {
        "member"
    } else {
        cfg.member_attribute.trim()
    };
    let user_filter = if cfg.user_search_filter.trim().is_empty() {
        "(objectClass=person)"
    } else {
        cfg.user_search_filter.trim()
    };
    let group_filter = if cfg.group_search_filter.trim().is_empty() {
        "(|(objectClass=group)(objectClass=groupOfNames)(objectClass=posixGroup))"
    } else {
        cfg.group_search_filter.trim()
    };

    // 1. Fetch users and track DN -> username
    let user_rs = ldap
        .search(
            cfg.user_base_dn.trim(),
            Scope::Subtree,
            user_filter,
            vec![username_attr, "displayName", "cn", "mail"],
        )
        .await
        .map_err(|e| format!("LDAP user search failed: {e}"))?
        .success()
        .map_err(|e| format!("LDAP user search error: {e}"))?;

    let mut users: Vec<SyncedUserRecord> = Vec::new();
    let mut dn_to_idx: HashMap<String, usize> = HashMap::new();
    let mut username_to_idx: HashMap<String, usize> = HashMap::new();

    for entry in user_rs.0.into_iter().take(MAX_LDAP_ENTRIES as usize) {
        let se = SearchEntry::construct(entry);
        let username = se
            .attrs
            .get(username_attr)
            .and_then(|v| v.first())
            .map(|s| s.trim().to_string())
            .unwrap_or_default();
        if username.is_empty() {
            continue;
        }
        let full_name = se
            .attrs
            .get("displayName")
            .or_else(|| se.attrs.get("cn"))
            .and_then(|v| v.first())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let email = se
            .attrs
            .get("mail")
            .and_then(|v| v.first())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let idx = users.len();
        dn_to_idx.insert(se.dn.to_ascii_lowercase(), idx);
        username_to_idx.insert(username.to_ascii_lowercase(), idx);
        users.push(SyncedUserRecord {
            username,
            full_name,
            email,
            disabled: false,
            groups: Vec::new(),
        });
    }

    // 2. Fetch groups if group_base_dn is configured
    let mut all_groups: HashSet<String> = HashSet::new();
    if !cfg.group_base_dn.trim().is_empty() {
        if let Ok(group_rs) = ldap
            .search(
                cfg.group_base_dn.trim(),
                Scope::Subtree,
                group_filter,
                vec![group_name_attr, member_attr, "memberUid"],
            )
            .await
        {
            if let Ok((entries, _)) = group_rs.success() {
                for entry in entries.into_iter().take(MAX_LDAP_ENTRIES as usize) {
                    let se = SearchEntry::construct(entry);
                    let group_name = se
                        .attrs
                        .get(group_name_attr)
                        .and_then(|v| v.first())
                        .map(|s| s.trim().to_string())
                        .unwrap_or_default();
                    if group_name.is_empty() {
                        continue;
                    }
                    all_groups.insert(group_name.clone());

                    if let Some(members) = se.attrs.get(member_attr) {
                        for m in members {
                            if let Some(&idx) = dn_to_idx.get(&m.to_ascii_lowercase()) {
                                users[idx].groups.push(group_name.clone());
                            }
                        }
                    }
                    if let Some(member_uids) = se.attrs.get("memberUid") {
                        for uid in member_uids {
                            if let Some(&idx) = username_to_idx.get(&uid.to_ascii_lowercase()) {
                                users[idx].groups.push(group_name.clone());
                            }
                        }
                    }
                }
            }
        }
    }

    let _ = ldap.unbind().await;
    let mut groups_vec: Vec<String> = all_groups.into_iter().collect();
    groups_vec.sort();
    Ok((users, groups_vec))
}

async fn run_sync_for_provider(
    state: &AppState,
    row: &ProviderRow,
    cfg: &IdentityProviderConfig,
    secret: &str,
    actor: &str,
    actor_ip: &str,
) -> ApiResult<ProviderSyncResponse> {
    let sync_result = match row.provider_type.as_str() {
        "authentik" => fetch_authentik_directory(state, cfg, secret).await,
        "ldap" => fetch_ldap_directory(cfg, secret).await,
        other => {
            return Err(ApiError::BadRequest(format!(
                "Directory sync is not supported for provider type '{other}'."
            )));
        }
    };

    let (users, groups) = match sync_result {
        Ok(data) => data,
        Err(err_msg) => {
            let _ = sqlx::query(
                r#"
                UPDATE guac_ui_identity_providers
                SET last_sync_at = NOW(),
                    last_sync_status = 'error',
                    last_sync_summary = $2,
                    updated_at = NOW()
                WHERE id = $1
                "#,
            )
            .bind(&row.id)
            .bind(&err_msg)
            .execute(&state.db)
            .await;

            return Ok(ProviderSyncResponse {
                ok: false,
                message: err_msg,
                users_created: 0,
                users_updated: 0,
                groups_created: 0,
                memberships_added: 0,
                total_users_seen: 0,
                total_groups_seen: 0,
            });
        }
    };

    let total_users_seen = users.len();
    let total_groups_seen = groups.len();
    let mut tx: Transaction<'_, Postgres> = state.db.begin().await?;
    let mut groups_created = 0usize;
    let mut group_ids: HashMap<String, i32> = HashMap::new();

    for group_name in &groups {
        let trimmed = group_name.trim();
        if trimmed.is_empty() || trimmed.len() > 128 {
            continue;
        }
        let (_, group_id, created) = upsert_guac_group(&mut tx, trimmed).await?;
        if created {
            groups_created += 1;
        }
        group_ids.insert(trimmed.to_ascii_lowercase(), group_id);
    }

    let mut users_created = 0usize;
    let mut users_updated = 0usize;
    let mut memberships_added = 0usize;

    for u in &users {
        let username = u.username.trim();
        if username.is_empty() || username.len() > 128 {
            continue;
        }
        let (entity_id, created) = upsert_guac_user(
            &mut tx,
            username,
            u.full_name.as_deref(),
            u.email.as_deref(),
            u.disabled,
        )
        .await?;
        if created {
            users_created += 1;
        } else {
            users_updated += 1;
        }

        for g_name in &u.groups {
            let trimmed_g = g_name.trim();
            if trimmed_g.is_empty() || trimmed_g.len() > 128 {
                continue;
            }
            let key = trimmed_g.to_ascii_lowercase();
            let group_id = if let Some(&gid) = group_ids.get(&key) {
                gid
            } else {
                let (_, gid, g_created) = upsert_guac_group(&mut tx, trimmed_g).await?;
                if g_created {
                    groups_created += 1;
                }
                group_ids.insert(key, gid);
                gid
            };
            if upsert_guac_membership(&mut tx, group_id, entity_id).await? {
                memberships_added += 1;
            }
        }
    }

    let summary = format!(
        "Synced {total_users_seen} user(s) (+{users_created} new, {users_updated} updated) and {total_groups_seen} group(s) (+{groups_created} new, +{memberships_added} memberships)."
    );

    sqlx::query(
        r#"
        UPDATE guac_ui_identity_providers
        SET last_sync_at = NOW(),
            last_sync_status = 'ok',
            last_sync_summary = $2,
            synced_users_count = $3,
            synced_groups_count = $4,
            updated_by = $5,
            updated_at = NOW()
        WHERE id = $1
        "#,
    )
    .bind(&row.id)
    .bind(&summary)
    .bind(total_users_seen as i32)
    .bind(total_groups_seen as i32)
    .bind(actor)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    record_audit_event(
        state,
        "IDENTITY_DIRECTORY_SYNCED",
        actor,
        actor_ip,
        "identity_provider",
        &row.name,
        "",
        json!({
            "id": row.id,
            "providerType": row.provider_type,
            "usersCreated": users_created,
            "usersUpdated": users_updated,
            "groupsCreated": groups_created,
            "membershipsAdded": memberships_added,
            "totalUsers": total_users_seen,
            "totalGroups": total_groups_seen,
        }),
    )
    .await;

    Ok(ProviderSyncResponse {
        ok: true,
        message: summary,
        users_created,
        users_updated,
        groups_created,
        memberships_added,
        total_users_seen,
        total_groups_seen,
    })
}

/// Periodically auto-sync enabled LDAP/Authentik providers whose `sync_interval_minutes > 0`
/// is due, coordinated across HA replicas via a PostgreSQL transaction advisory lock.
pub fn spawn_identity_autosync_task(state: AppState) {
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(5 * 60));
        loop {
            interval.tick().await;
            let locked: bool = match sqlx::query_scalar("SELECT pg_try_advisory_lock(948271629)")
                .fetch_one(&state.db)
                .await
            {
                Ok(v) => v,
                Err(_) => continue,
            };
            if !locked {
                continue;
            }

            let due: Result<Vec<ProviderRow>, sqlx::Error> = sqlx::query_as(
                r#"
                SELECT id, name, provider_type, enabled, description, config, secret_encrypted,
                       sync_interval_minutes, last_sync_at, last_sync_status, last_sync_summary,
                       synced_users_count, synced_groups_count,
                       created_by, updated_by, created_at, updated_at
                FROM guac_ui_identity_providers
                WHERE enabled = TRUE
                  AND provider_type IN ('authentik', 'ldap')
                  AND sync_interval_minutes > 0
                  AND (
                      last_sync_at IS NULL
                      OR last_sync_at < NOW() - make_interval(mins => sync_interval_minutes)
                  )
                "#,
            )
            .fetch_all(&state.db)
            .await;

            if let Ok(rows) = due {
                for row in rows {
                    let cfg: IdentityProviderConfig =
                        serde_json::from_value(row.config.clone()).unwrap_or_default();
                    let secret = decrypt_secret(&state.config.vault_key, &row.secret_encrypted)
                        .unwrap_or_default();
                    match run_sync_for_provider(&state, &row, &cfg, &secret, "system-autosync", "").await {
                        Ok(res) => tracing::info!(provider = %row.name, ok = res.ok, message = %res.message, "Identity auto-sync completed"),
                        Err(err) => tracing::warn!(provider = %row.name, error = %err, "Identity auto-sync error"),
                    }
                }
            }

            let _ = sqlx::query("SELECT pg_advisory_unlock(948271629)")
                .execute(&state.db)
                .await;
        }
    });
}
