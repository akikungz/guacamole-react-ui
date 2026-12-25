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
use ldap3::{Ldap, LdapConnAsync, LdapConnSettings, ResultEntry, Scope, SearchEntry, adapters::PagedResults};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{FromRow, Postgres, Transaction};
use uuid::Uuid;

use crate::{
    auth::{IdentityManageUser, extract_client_ip},
    cluster::{broadcast_policy_invalidate, terminate_all_user_sessions},
    config::Config,
    error::{ApiError, ApiResult},
    netsec::{validate_outbound_hostname_static, validate_outbound_url, validate_outbound_url_static},
    routes::{
        audit::record_audit_event,
        credentials::{decrypt_secret_with_config, encrypt_secret},
    },
    state::AppState,
    tls::{build_reqwest_client, build_rustls_client_config, validate_optional_ca_pem},
};

const MAX_LDAP_ENTRIES: usize = 10_000;
const LDAP_PAGE_SIZE: i32 = 500;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IdentityProviderConfig {
    // OIDC / Shared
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
    // SAML 2.0 Service Provider
    #[serde(default)]
    pub idp_metadata_url: String,
    #[serde(default)]
    pub idp_entity_id: String,
    #[serde(default)]
    pub idp_sso_url: String,
    #[serde(default)]
    pub idp_certificate_pem: String,
    #[serde(default)]
    pub sp_entity_id: String,
    #[serde(default)]
    pub acs_url: String,
    #[serde(default)]
    pub groups_attribute: String,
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
    // Enterprise PKI & lifecycle controls
    #[serde(default)]
    pub ca_cert_pem: String,
    #[serde(default = "default_true")]
    pub reconcile_groups: bool,
}

impl Default for IdentityProviderConfig {
    fn default() -> Self {
        Self {
            base_url: String::new(),
            issuer_url: String::new(),
            jwks_url: String::new(),
            client_id: String::new(),
            redirect_uri: String::new(),
            username_claim: String::new(),
            groups_claim: String::new(),
            idp_metadata_url: String::new(),
            idp_entity_id: String::new(),
            idp_sso_url: String::new(),
            idp_certificate_pem: String::new(),
            sp_entity_id: String::new(),
            acs_url: String::new(),
            groups_attribute: String::new(),
            hostname: String::new(),
            port: None,
            encryption_method: String::new(),
            user_base_dn: String::new(),
            group_base_dn: String::new(),
            bind_dn: String::new(),
            username_attribute: String::new(),
            group_name_attribute: String::new(),
            member_attribute: String::new(),
            user_search_filter: String::new(),
            group_search_filter: String::new(),
            ca_cert_pem: String::new(),
            reconcile_groups: true,
        }
    }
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
    pub memberships_removed: usize,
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

fn validate_provider_request(
    req: &UpsertIdentityProviderRequest,
    allow_unsafe_urls: bool,
) -> ApiResult<()> {
    let name = req.name.trim();
    if name.is_empty() || name.len() > 120 {
        return Err(ApiError::BadRequest(
            "Provider name is required (max 120 characters).".into(),
        ));
    }
    match req.provider_type.as_str() {
        "oidc" => {
            validate_outbound_url_static(&req.config.issuer_url, allow_unsafe_urls)
                .map_err(|e| ApiError::BadRequest(format!("OIDC Issuer URL invalid: {e}")))?;
            if !req.config.jwks_url.trim().is_empty() {
                validate_outbound_url_static(&req.config.jwks_url, allow_unsafe_urls)
                    .map_err(|e| ApiError::BadRequest(format!("OIDC JWKS URL invalid: {e}")))?;
            }
        }
        "saml" => {
            let meta_url = req.config.idp_metadata_url.trim();
            let sso_url = req.config.idp_sso_url.trim();
            let cert_pem = req.config.idp_certificate_pem.trim();
            if meta_url.is_empty() {
                validate_outbound_url_static(sso_url, allow_unsafe_urls)
                    .map_err(|e| ApiError::BadRequest(format!("SAML IdP SSO URL invalid: {e}")))?;
                if cert_pem.is_empty() {
                    return Err(ApiError::BadRequest(
                        "SAML IdP X.509 signing certificate is required when Metadata XML URL is not set.".into(),
                    ));
                }
                crate::routes::saml::parse_x509_certs_from_pem_or_b64(cert_pem)
                    .map_err(ApiError::BadRequest)?;
            } else {
                validate_outbound_url_static(meta_url, allow_unsafe_urls).map_err(|e| {
                    ApiError::BadRequest(format!("SAML IdP Metadata XML URL invalid: {e}"))
                })?;
            }
        }
        "ldap" => {
            validate_outbound_hostname_static(&req.config.hostname, allow_unsafe_urls)
                .map_err(|e| ApiError::BadRequest(format!("LDAP hostname invalid: {e}")))?;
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
                "Provider type must be oidc, saml, or ldap.".into(),
            ));
        }
    }
    validate_optional_ca_pem(&req.config.ca_cert_pem).map_err(ApiError::BadRequest)?;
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
    IdentityManageUser(_user): IdentityManageUser,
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

    let auditor_groups: Vec<String> = sqlx::query_scalar(
        r#"
        SELECT subject_name
        FROM guac_ui_role_assignments
        WHERE role_id = 'role-auditor' AND subject_type = 'group'
        ORDER BY LOWER(subject_name) ASC
        "#,
    )
    .fetch_all(&state.db)
    .await
    .unwrap_or_default();

    let soc_operator_groups: Vec<String> = sqlx::query_scalar(
        r#"
        SELECT subject_name
        FROM guac_ui_role_assignments
        WHERE role_id = 'role-soc-operator' AND subject_type = 'group'
        ORDER BY LOWER(subject_name) ASC
        "#,
    )
    .fetch_all(&state.db)
    .await
    .unwrap_or_default();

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
    IdentityManageUser(_user): IdentityManageUser,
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
    IdentityManageUser(user): IdentityManageUser,
    Json(payload): Json<UpsertIdentityProviderRequest>,
) -> ApiResult<(StatusCode, Json<IdentityProviderDto>)> {
    validate_provider_request(&payload, state.config.allow_unsafe_outbound_urls)?;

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
    IdentityManageUser(user): IdentityManageUser,
    Path(id): Path<String>,
    Json(payload): Json<UpsertIdentityProviderRequest>,
) -> ApiResult<Json<IdentityProviderDto>> {
    validate_provider_request(&payload, state.config.allow_unsafe_outbound_urls)?;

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
    IdentityManageUser(user): IdentityManageUser,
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
    let secret = decrypt_secret_with_config(&state.config, &row.secret_encrypted)?;
    Ok((row, config, secret))
}

/// POST /custom-api/identity/providers/{id}/test (admin only)
pub async fn test_provider(
    State(state): State<AppState>,
    IdentityManageUser(_user): IdentityManageUser,
    Path(id): Path<String>,
) -> ApiResult<Json<ProviderTestResponse>> {
    let (row, cfg, secret) = load_provider_with_secret(&state, &id).await?;

    let result = match row.provider_type.as_str() {
        "oidc" => test_oidc(&state, &cfg).await,
        "saml" => crate::routes::saml::test_saml_provider(&state, &cfg).await,
        "ldap" => test_ldap(&state.config, &cfg, &secret).await,
        other => Ok(ProviderTestResponse {
            ok: false,
            message: format!("Unsupported provider type '{other}'."),
            details: json!({}),
        }),
    }?;

    Ok(Json(result))
}

async fn test_oidc(state: &AppState, cfg: &IdentityProviderConfig) -> ApiResult<ProviderTestResponse> {
    let issuer = normalize_url(&cfg.issuer_url);
    let discovery_url = format!("{issuer}/.well-known/openid-configuration");
    let validated_url =
        match validate_outbound_url(&discovery_url, state.config.allow_unsafe_outbound_urls).await {
            Ok(u) => u,
            Err(msg) => {
                return Ok(ProviderTestResponse {
                    ok: false,
                    message: msg,
                    details: json!({}),
                });
            }
        };

    let custom_client;
    let client = if cfg.ca_cert_pem.trim().is_empty() {
        &state.http
    } else {
        custom_client = match build_reqwest_client(
            &state.config,
            Some(&cfg.ca_cert_pem),
            Duration::from_secs(10),
        ) {
            Ok(c) => c,
            Err(msg) => {
                return Ok(ProviderTestResponse {
                    ok: false,
                    message: msg,
                    details: json!({}),
                });
            }
        };
        &custom_client
    };

    match client
        .get(validated_url)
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
            if !jwks_uri.is_empty()
                && let Ok(validated_jwks) =
                    validate_outbound_url(&jwks_uri, state.config.allow_unsafe_outbound_urls).await
                && (validated_jwks.scheme() == "https" || state.config.allow_unsafe_outbound_urls)
                && let Ok(jwks_resp) = client
                    .get(validated_jwks)
                    .timeout(Duration::from_secs(10))
                    .send()
                    .await
                && let Ok(jwks_doc) = jwks_resp.json::<Value>().await
            {
                key_count = jwks_doc
                    .get("keys")
                    .and_then(Value::as_array)
                    .map(Vec::len)
                    .unwrap_or(0);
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

async fn test_ldap(
    app_cfg: &Config,
    cfg: &IdentityProviderConfig,
    bind_password: &str,
) -> ApiResult<ProviderTestResponse> {
    let (url, use_starttls) = build_ldap_url(cfg);
    let tls_cfg = match build_rustls_client_config(app_cfg, Some(&cfg.ca_cert_pem)) {
        Ok(c) => c,
        Err(msg) => {
            return Ok(ProviderTestResponse {
                ok: false,
                message: msg,
                details: json!({ "url": url }),
            });
        }
    };
    let settings = LdapConnSettings::new()
        .set_conn_timeout(Duration::from_secs(8))
        .set_starttls(use_starttls)
        .set_config(tls_cfg);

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

    if !cfg.bind_dn.trim().is_empty()
        && let Err(err) = ldap.simple_bind(cfg.bind_dn.trim(), bind_password).await {
            let _ = ldap.unbind().await;
            return Ok(ProviderTestResponse {
                ok: false,
                message: format!("LDAP bind failed: {err}"),
                details: json!({ "url": url, "bindDn": cfg.bind_dn }),
            });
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

/// POST /custom-api/identity/providers/{id}/sync (identity.manage / admin)
pub async fn sync_provider(
    State(state): State<AppState>,
    headers: HeaderMap,
    IdentityManageUser(user): IdentityManageUser,
    Path(id): Path<String>,
) -> ApiResult<Json<ProviderSyncResponse>> {
    let (row, cfg, secret) = load_provider_with_secret(&state, &id).await?;
    if matches!(row.provider_type.as_str(), "oidc" | "saml") {
        return Err(ApiError::BadRequest(
            "OIDC and SAML do not expose a directory pull API. Use Just-in-Time provisioning on login, configure SCIM 2.0 Provisioning for push sync & offboarding, or use LDAP / Active Directory for pull sync."
                .into(),
        ));
    }
    let actor_ip = extract_client_ip(&headers);
    let res = run_sync_for_provider(&state, &row, &cfg, &secret, &user.username, &actor_ip).await?;
    Ok(Json(res))
}

/// Synchronize a user's IdP/AD-managed group memberships without touching manually assigned local groups.
/// Returns `(added, removed)`.
pub(crate) async fn reconcile_provider_group_memberships(
    tx: &mut Transaction<'_, Postgres>,
    user_entity_id: i32,
    provider_id: &str,
    current_group_ids: &HashSet<i32>,
    reconcile: bool,
) -> ApiResult<(usize, usize)> {
    let mut added = 0usize;
    let mut removed = 0usize;

    for &gid in current_group_ids {
        if upsert_guac_membership(tx, gid, user_entity_id).await? {
            added += 1;
        }
        sqlx::query(
            r#"
            INSERT INTO guac_ui_managed_group_memberships (entity_id, user_group_id, source_provider_id, updated_at)
            VALUES ($1, $2, $3, NOW())
            ON CONFLICT (entity_id, user_group_id, source_provider_id)
            DO UPDATE SET updated_at = NOW()
            "#,
        )
        .bind(user_entity_id)
        .bind(gid)
        .bind(provider_id)
        .execute(&mut **tx)
        .await?;
    }

    if reconcile {
        let managed_gids: Vec<i32> = sqlx::query_scalar(
            r#"
            SELECT user_group_id
            FROM guac_ui_managed_group_memberships
            WHERE entity_id = $1 AND source_provider_id = $2
            "#,
        )
        .bind(user_entity_id)
        .bind(provider_id)
        .fetch_all(&mut **tx)
        .await?;

        for old_gid in managed_gids {
            if current_group_ids.contains(&old_gid) {
                continue;
            }
            sqlx::query(
                r#"
                DELETE FROM guac_ui_managed_group_memberships
                WHERE entity_id = $1 AND user_group_id = $2 AND source_provider_id = $3
                "#,
            )
            .bind(user_entity_id)
            .bind(old_gid)
            .bind(provider_id)
            .execute(&mut **tx)
            .await?;

            // Only drop from guacamole_user_group_member if no other IdP/AD provider manages this link.
            let still_managed: Option<i32> = sqlx::query_scalar(
                r#"
                SELECT 1
                FROM guac_ui_managed_group_memberships
                WHERE entity_id = $1 AND user_group_id = $2
                LIMIT 1
                "#,
            )
            .bind(user_entity_id)
            .bind(old_gid)
            .fetch_optional(&mut **tx)
            .await?;

            if still_managed.is_none() {
                let del = sqlx::query(
                    r#"
                    DELETE FROM guacamole_user_group_member
                    WHERE user_group_id = $1 AND member_entity_id = $2
                    "#,
                )
                .bind(old_gid)
                .bind(user_entity_id)
                .execute(&mut **tx)
                .await?;
                if del.rows_affected() > 0 {
                    removed += 1;
                }
            }
        }
    }

    Ok((added, removed))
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

    crate::rbac::sync_subject_system_permissions_tx(tx, "group", name).await?;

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

    crate::rbac::sync_subject_system_permissions_tx(tx, "user", username).await?;

    Ok((entity_id, true))
}

async fn ldap_paged_search(
    ldap: &mut Ldap,
    base: &str,
    filter: &str,
    attrs: Vec<&str>,
    max_entries: usize,
) -> Result<Vec<ResultEntry>, String> {
    let adapter = PagedResults::new(LDAP_PAGE_SIZE);
    let mut entries = Vec::new();
    match ldap
        .streaming_search_with(adapter, base, Scope::Subtree, filter, attrs.clone())
        .await
    {
        Ok(mut stream) => {
            while let Ok(Some(entry)) = stream.next().await {
                entries.push(entry);
                if entries.len() >= max_entries {
                    break;
                }
            }
            let _ = stream.finish().await;
            if !entries.is_empty() {
                return Ok(entries);
            }
        }
        Err(err) => {
            tracing::warn!(error = %err, "LDAP paged search unavailable; falling back to unpaged search");
        }
    }

    let (fallback, _res) = ldap
        .search(base, Scope::Subtree, filter, attrs)
        .await
        .map_err(|e| format!("LDAP search failed: {e}"))?
        .success()
        .map_err(|e| format!("LDAP search error: {e}"))?;
    Ok(fallback.into_iter().take(max_entries).collect())
}

async fn fetch_ldap_directory(
    app_cfg: &Config,
    cfg: &IdentityProviderConfig,
    bind_password: &str,
) -> Result<(Vec<SyncedUserRecord>, Vec<String>), String> {
    let (url, use_starttls) = build_ldap_url(cfg);
    let tls_cfg = build_rustls_client_config(app_cfg, Some(&cfg.ca_cert_pem))?;
    let settings = LdapConnSettings::new()
        .set_conn_timeout(Duration::from_secs(10))
        .set_starttls(use_starttls)
        .set_config(tls_cfg);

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

    // 1. Fetch users with RFC 2696 Paged Results (supports AD forests > MaxPageSize 1000).
    let user_entries = ldap_paged_search(
        &mut ldap,
        cfg.user_base_dn.trim(),
        user_filter,
        vec![username_attr, "displayName", "cn", "mail"],
        MAX_LDAP_ENTRIES,
    )
    .await
    .map_err(|e| format!("LDAP user search failed: {e}"))?;

    let mut users: Vec<SyncedUserRecord> = Vec::new();
    let mut dn_to_idx: HashMap<String, usize> = HashMap::new();
    let mut username_to_idx: HashMap<String, usize> = HashMap::new();

    for entry in user_entries {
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

    // 2. Fetch groups with RFC 2696 Paged Results if group_base_dn is configured.
    let mut all_groups: HashSet<String> = HashSet::new();
    if !cfg.group_base_dn.trim().is_empty()
        && let Ok(entries) = ldap_paged_search(
            &mut ldap,
            cfg.group_base_dn.trim(),
            group_filter,
            vec![group_name_attr, member_attr, "memberUid"],
            MAX_LDAP_ENTRIES,
        )
        .await
    {
        for entry in entries {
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
        "ldap" => fetch_ldap_directory(&state.config, cfg, secret).await,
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
                memberships_removed: 0,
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
    let mut memberships_removed = 0usize;
    let mut disabled_users: Vec<String> = Vec::new();

    for u in &users {
        let username = u.username.trim();
        if username.is_empty() || username.len() > 128 {
            continue;
        }
        if u.disabled {
            disabled_users.push(username.to_string());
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

        let mut user_group_ids: HashSet<i32> = HashSet::new();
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
            user_group_ids.insert(group_id);
        }

        let (added, removed) = reconcile_provider_group_memberships(
            &mut tx,
            entity_id,
            &row.id,
            &user_group_ids,
            cfg.reconcile_groups,
        )
        .await?;
        memberships_added += added;
        memberships_removed += removed;
    }

    let summary = format!(
        "Synced {total_users_seen} user(s) (+{users_created} new, {users_updated} updated) and {total_groups_seen} group(s) (+{groups_created} new, +{memberships_added}/-{memberships_removed} memberships)."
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

    if memberships_removed > 0 {
        state.invalidate_policy_cache().await;
        broadcast_policy_invalidate(state).await;
    }

    for uname in disabled_users {
        terminate_all_user_sessions(
            state,
            &uname,
            actor,
            actor_ip,
            "User disabled by directory sync",
        )
        .await;
    }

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
            "membershipsRemoved": memberships_removed,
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
        memberships_removed,
        total_users_seen,
        total_groups_seen,
    })
}

/// Periodically auto-sync enabled LDAP providers whose `sync_interval_minutes > 0`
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
                  AND provider_type = 'ldap'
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
                    let secret = decrypt_secret_with_config(&state.config, &row.secret_encrypted)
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
