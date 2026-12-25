use std::{collections::HashSet, time::Duration};

use axum::{
    Json,
    extract::{Path, Query, State},
    http::HeaderMap,
    response::Redirect,
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{Duration as ChronoDuration, Utc};
use jsonwebtoken::{
    Algorithm, DecodingKey, Validation, decode, decode_header,
    jwk::{Jwk, JwkSet},
};
use ldap3::{LdapConnAsync, LdapConnSettings, Scope, SearchEntry};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{FromRow, Postgres, Transaction};
use url::Url;
use uuid::Uuid;

use crate::{
    auth::{extract_client_ip, is_user_disabled_in_db},
    cluster::broadcast_policy_invalidate,
    config::Config,
    error::{ApiError, ApiResult},
    netsec::validate_outbound_url,
    routes::{
        audit::record_audit_event,
        credentials::{decrypt_secret_with_config, encrypt_secret},
        identity::{
            IdentityProviderConfig, build_ldap_url, reconcile_provider_group_memberships,
            upsert_guac_group, upsert_guac_user,
        },
    },
    state::AppState,
    tls::{build_reqwest_client, build_rustls_client_config},
};

pub const INTERNAL_AUTH_HEADER: &str = "X-Bastion-Auth-User";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicAuthProvider {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicAuthProvidersResponse {
    pub has_ldap: bool,
    pub enforce_sso_for_non_admins: bool,
    pub oidc_providers: Vec<PublicAuthProvider>,
    pub saml_providers: Vec<PublicAuthProvider>,
}

#[derive(Debug, Deserialize)]
pub struct OidcLoginQuery {
    pub from: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct OidcCallbackQuery {
    pub code: Option<String>,
    pub state: Option<String>,
    pub error: Option<String>,
    pub error_description: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct OidcExchangeRequest {
    pub ticket: String,
}

#[derive(FromRow)]
struct EnabledProviderRow {
    id: String,
    name: String,
    config: Value,
    secret_encrypted: String,
}

#[derive(FromRow)]
struct ConsumedOidcState {
    code_verifier: String,
    nonce: String,
    redirect_uri: String,
    return_to: String,
}

/// Escape special characters for RFC 4515 LDAP search filters.
pub fn escape_ldap_filter_value(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for c in input.chars() {
        match c {
            '\\' => out.push_str("\\5c"),
            '*' => out.push_str("\\2a"),
            '(' => out.push_str("\\28"),
            ')' => out.push_str("\\29"),
            '\0' => out.push_str("\\00"),
            other => out.push(other),
        }
    }
    out
}

/// Compute RFC 7636 PKCE S256 code challenge from a code verifier.
pub fn compute_pkce_s256_challenge(verifier: &str) -> String {
    let digest = Sha256::digest(verifier.as_bytes());
    URL_SAFE_NO_PAD.encode(digest)
}

pub(crate) fn random_token_b64() -> String {
    // Combine two independent SHA-256 digests of 4 UUIDv4 CSPRNG values (64 bytes -> 86 chars).
    let mut h1 = Sha256::new();
    h1.update(Uuid::new_v4().as_bytes());
    h1.update(Uuid::new_v4().as_bytes());
    let mut h2 = Sha256::new();
    h2.update(Uuid::new_v4().as_bytes());
    h2.update(Uuid::new_v4().as_bytes());
    let mut bytes = Vec::with_capacity(64);
    bytes.extend_from_slice(&h1.finalize());
    bytes.extend_from_slice(&h2.finalize());
    URL_SAFE_NO_PAD.encode(bytes)
}

pub fn sanitize_return_to(raw: Option<&str>) -> String {
    let trimmed = raw.unwrap_or("").trim();
    if trimmed.starts_with('/') && !trimmed.starts_with("//") && !trimmed.contains(['\r', '\n']) {
        trimmed.chars().take(512).collect()
    } else {
        "/".to_string()
    }
}

/// Extract `(username, full_name, email, groups)` from an OIDC ID token / userinfo claim set.
pub fn extract_oidc_claims(
    claims: &Value,
    username_claim: &str,
    groups_claim: &str,
) -> (Option<String>, Option<String>, Option<String>, Vec<String>) {
    let pick_str = |key: &str| {
        claims
            .get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    };

    let custom_user_key = username_claim.trim();
    let username = if !custom_user_key.is_empty() {
        pick_str(custom_user_key)
    } else {
        None
    }
    .or_else(|| pick_str("preferred_username"))
    .or_else(|| pick_str("email"))
    .or_else(|| pick_str("sub"));

    let full_name = pick_str("name").or_else(|| {
        match (pick_str("given_name"), pick_str("family_name")) {
            (Some(g), Some(f)) => Some(format!("{g} {f}")),
            (Some(g), None) => Some(g),
            (None, Some(f)) => Some(f),
            (None, None) => None,
        }
    });
    let email = pick_str("email");

    let g_key = if groups_claim.trim().is_empty() {
        "groups"
    } else {
        groups_claim.trim()
    };
    let mut groups = Vec::new();
    if let Some(val) = claims.get(g_key) {
        if let Some(arr) = val.as_array() {
            for item in arr {
                if let Some(s) = item.as_str() {
                    let trimmed = s.trim();
                    if !trimmed.is_empty() && trimmed.len() <= 128 {
                        groups.push(trimmed.to_string());
                    }
                }
            }
        } else if let Some(s) = val.as_str() {
            for part in s.split(',') {
                let trimmed = part.trim();
                if !trimmed.is_empty() && trimmed.len() <= 128 {
                    groups.push(trimmed.to_string());
                }
            }
        }
    }

    (username, full_name, email, groups)
}

pub(crate) async fn jit_provision_user_and_groups(
    state: &AppState,
    provider_id: &str,
    reconcile_groups: bool,
    username: &str,
    full_name: Option<&str>,
    email: Option<&str>,
    groups: &[String],
) -> ApiResult<()> {
    if is_user_disabled_in_db(&state.db, username).await? {
        return Err(ApiError::Forbidden(
            "This user account has been disabled by administrator or directory policy.".into(),
        ));
    }
    let mut tx: Transaction<'_, Postgres> = state.db.begin().await?;
    let (user_entity_id, _) = upsert_guac_user(&mut tx, username, full_name, email, false).await?;
    let mut current_group_ids: HashSet<i32> = HashSet::new();
    for g in groups {
        let trimmed = g.trim();
        if trimmed.is_empty() || trimmed.len() > 128 {
            continue;
        }
        let (_, group_id, _) = upsert_guac_group(&mut tx, trimmed).await?;
        current_group_ids.insert(group_id);
    }
    let (_added, removed) = reconcile_provider_group_memberships(
        &mut tx,
        user_entity_id,
        provider_id,
        &current_group_ids,
        reconcile_groups,
    )
    .await?;
    tx.commit().await?;
    if removed > 0 {
        state.invalidate_policy_cache().await;
        broadcast_policy_invalidate(state).await;
    }
    Ok(())
}

/// Exchange an authenticated username for a real Apache Guacamole session token
/// via the internal `X-Bastion-Auth-User` header (stripped from all external requests).
pub async fn mint_guacamole_token_for_user(
    state: &AppState,
    username: &str,
    actor_ip: &str,
) -> ApiResult<Value> {
    if is_user_disabled_in_db(&state.db, username).await? {
        return Err(ApiError::AccountDisabled(
            "This user account has been disabled.".into(),
        ));
    }
    let url = format!("{}/api/tokens", state.config.guacamole_url);
    let mut req = state
        .http
        .post(&url)
        .header(INTERNAL_AUTH_HEADER, username)
        .header("content-type", "application/x-www-form-urlencoded")
        .body("");
    if !actor_ip.is_empty() {
        req = req.header("x-forwarded-for", actor_ip);
    }

    let resp = req
        .send()
        .await
        .map_err(|e| ApiError::UpstreamAuth(format!("Guacamole token mint failed: {e}")))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        tracing::error!(status = %status, body = %text, username = %username, "Failed to mint Guacamole token via internal header auth");
        return Err(ApiError::UpstreamAuth(
            "Unable to establish Guacamole session (ensure HTTP_AUTH_ENABLED=true is set on guacamole).".into(),
        ));
    }

    let auth: Value = resp
        .json()
        .await
        .map_err(|e| ApiError::UpstreamAuth(format!("Invalid token JSON from Guacamole: {e}")))?;
    if auth.get("authToken").and_then(Value::as_str).is_none() {
        return Err(ApiError::UpstreamAuth(
            "Guacamole token response missing authToken.".into(),
        ));
    }
    Ok(auth)
}

/// Attempt LDAP authentication against all enabled UI-configured LDAP providers.
/// Returns:
/// - `None` when no enabled LDAP provider matched the user (allowing local fallback).
/// - `Some(Ok(auth_json))` on successful LDAP bind + JIT provisioning + token mint.
/// - `Some(Err(message))` when the user exists in LDAP but authentication failed.
pub async fn try_ldap_login(
    state: &AppState,
    username: &str,
    password: &str,
    actor_ip: &str,
) -> Option<Result<Value, String>> {
    let trimmed_user = username.trim();
    if trimmed_user.is_empty() || password.is_empty() {
        return None;
    }

    let providers: Vec<EnabledProviderRow> = sqlx::query_as(
        r#"
        SELECT id, name, config, secret_encrypted
        FROM guac_ui_identity_providers
        WHERE enabled = TRUE AND provider_type = 'ldap'
        ORDER BY updated_at DESC, name ASC
        "#,
    )
    .fetch_all(&state.db)
    .await
    .ok()?;

    if providers.is_empty() {
        return None;
    }

    let mut matched_any_user = false;
    let mut last_err = String::new();

    for provider in providers {
        let cfg: IdentityProviderConfig = match serde_json::from_value(provider.config) {
            Ok(c) => c,
            Err(_) => continue,
        };
        let bind_password = decrypt_secret_with_config(&state.config, &provider.secret_encrypted)
            .unwrap_or_default();

        match ldap_authenticate_single(&state.config, &cfg, &bind_password, trimmed_user, password).await {
            LdapAttempt::UserNotFound => continue,
            LdapAttempt::InvalidPassword => {
                matched_any_user = true;
                last_err = format!("Invalid credentials for LDAP provider '{}'.", provider.name);
                continue;
            }
            LdapAttempt::Error(msg) => {
                tracing::warn!(provider = %provider.name, error = %msg, "LDAP login attempt failed");
                last_err = msg;
                continue;
            }
            LdapAttempt::Authenticated {
                username: resolved_username,
                full_name,
                email,
                groups,
            } => {
                if let Err(err) = jit_provision_user_and_groups(
                    state,
                    &provider.id,
                    cfg.reconcile_groups,
                    &resolved_username,
                    full_name.as_deref(),
                    email.as_deref(),
                    &groups,
                )
                .await
                {
                    tracing::error!(error = %err, username = %resolved_username, "LDAP JIT provisioning failed");
                    return Some(Err("Failed to provision user account from LDAP.".into()));
                }

                match mint_guacamole_token_for_user(state, &resolved_username, actor_ip).await {
                    Ok(auth_json) => {
                        let ds = auth_json
                            .get("dataSource")
                            .and_then(Value::as_str)
                            .unwrap_or("");
                        record_audit_event(
                            state,
                            "AUTH_LOGIN_SUCCESS",
                            &resolved_username,
                            actor_ip,
                            "auth",
                            ds,
                            "User authenticated via LDAP",
                            json!({
                                "dataSource": ds,
                                "provider": provider.name,
                                "authMethod": "ldap",
                                "groupsCount": groups.len(),
                            }),
                        )
                        .await;
                        return Some(Ok(auth_json));
                    }
                    Err(err) => {
                        tracing::error!(error = %err, username = %resolved_username, "Failed to mint Guacamole token after LDAP bind");
                        return Some(Err(err.to_string()));
                    }
                }
            }
        }
    }

    if matched_any_user {
        Some(Err(last_err))
    } else {
        None
    }
}

enum LdapAttempt {
    UserNotFound,
    InvalidPassword,
    Error(String),
    Authenticated {
        username: String,
        full_name: Option<String>,
        email: Option<String>,
        groups: Vec<String>,
    },
}

async fn ldap_authenticate_single(
    app_cfg: &Config,
    cfg: &IdentityProviderConfig,
    bind_password: &str,
    username: &str,
    password: &str,
) -> LdapAttempt {
    let (url, use_starttls) = build_ldap_url(cfg);
    let tls_cfg = match build_rustls_client_config(app_cfg, Some(&cfg.ca_cert_pem)) {
        Ok(c) => c,
        Err(err) => return LdapAttempt::Error(err),
    };
    let settings = LdapConnSettings::new()
        .set_conn_timeout(Duration::from_secs(8))
        .set_starttls(use_starttls)
        .set_config(tls_cfg.clone());

    let (conn, mut ldap) = match LdapConnAsync::with_settings(settings, &url).await {
        Ok(pair) => pair,
        Err(err) => return LdapAttempt::Error(format!("LDAP connection failed: {err}")),
    };
    ldap3::drive!(conn);

    if !cfg.bind_dn.trim().is_empty() {
        let svc_ok = match ldap.simple_bind(cfg.bind_dn.trim(), bind_password).await {
            Ok(res) => res.success().is_ok(),
            Err(_) => false,
        };
        if !svc_ok {
            let _ = ldap.unbind().await;
            return LdapAttempt::Error("LDAP service bind failed.".into());
        }
    }

    let username_attr = if cfg.username_attribute.trim().is_empty() {
        "uid"
    } else {
        cfg.username_attribute.trim()
    };
    let base_filter = if cfg.user_search_filter.trim().is_empty() {
        "(objectClass=person)"
    } else {
        cfg.user_search_filter.trim()
    };
    let escaped_user = escape_ldap_filter_value(username);
    let filter = format!("(&{base_filter}({username_attr}={escaped_user}))");

    let search = ldap
        .search(
            cfg.user_base_dn.trim(),
            Scope::Subtree,
            &filter,
            vec![username_attr, "displayName", "cn", "mail"],
        )
        .await;

    let (entries, _) = match search.and_then(|r| r.success()) {
        Ok(ok) => ok,
        Err(err) => {
            let _ = ldap.unbind().await;
            return LdapAttempt::Error(format!("LDAP user search failed: {err}"));
        }
    };

    let Some(entry) = entries.into_iter().next() else {
        let _ = ldap.unbind().await;
        return LdapAttempt::UserNotFound;
    };

    let se = SearchEntry::construct(entry);
    let user_dn = se.dn.clone();
    let resolved_username = se
        .attrs
        .get(username_attr)
        .and_then(|v| v.first())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| username.to_string());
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

    // Fetch groups on the service-bound connection before unbinding.
    let mut groups = Vec::new();
    if !cfg.group_base_dn.trim().is_empty() {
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
        let group_base_filter = if cfg.group_search_filter.trim().is_empty() {
            "(|(objectClass=group)(objectClass=groupOfNames)(objectClass=posixGroup))"
        } else {
            cfg.group_search_filter.trim()
        };
        let escaped_dn = escape_ldap_filter_value(&user_dn);
        let group_filter = format!(
            "(&{group_base_filter}(|({member_attr}={escaped_dn})(memberUid={escaped_user})))"
        );
        if let Ok(grs) = ldap
            .search(
                cfg.group_base_dn.trim(),
                Scope::Subtree,
                &group_filter,
                vec![group_name_attr],
            )
            .await
            && let Ok((g_entries, _)) = grs.success() {
                for ge in g_entries {
                    let gse = SearchEntry::construct(ge);
                    if let Some(g_name) = gse.attrs.get(group_name_attr).and_then(|v| v.first()) {
                        let t = g_name.trim();
                        if !t.is_empty() && !groups.iter().any(|existing: &String| existing.eq_ignore_ascii_case(t)) {
                            groups.push(t.to_string());
                        }
                    }
                }
            }
    }
    let _ = ldap.unbind().await;

    // Verify user password on a fresh LDAP connection.
    let user_settings = LdapConnSettings::new()
        .set_conn_timeout(Duration::from_secs(8))
        .set_starttls(use_starttls)
        .set_config(tls_cfg);
    let (u_conn, mut u_ldap) = match LdapConnAsync::with_settings(user_settings, &url).await {
        Ok(pair) => pair,
        Err(err) => return LdapAttempt::Error(format!("LDAP auth connection failed: {err}")),
    };
    ldap3::drive!(u_conn);

    let bind_ok = match u_ldap.simple_bind(&user_dn, password).await {
        Ok(r) => r.success().is_ok(),
        Err(_) => false,
    };
    let _ = u_ldap.unbind().await;
    if !bind_ok {
        return LdapAttempt::InvalidPassword;
    }

    LdapAttempt::Authenticated {
        username: resolved_username,
        full_name,
        email,
        groups,
    }
}

/// GET /custom-api/auth/providers (public — powers login screen SSO buttons)
pub async fn list_public_auth_providers(
    State(state): State<AppState>,
) -> ApiResult<Json<PublicAuthProvidersResponse>> {
    let rows: Vec<(String, String, String)> = sqlx::query_as(
        r#"
        SELECT id, name, provider_type
        FROM guac_ui_identity_providers
        WHERE enabled = TRUE
          AND provider_type IN ('ldap', 'oidc', 'saml')
        ORDER BY name ASC
        "#,
    )
    .fetch_all(&state.db)
    .await?;

    let mut has_ldap = false;
    let mut oidc_providers = Vec::new();
    let mut saml_providers = Vec::new();
    for (id, name, provider_type) in rows {
        if provider_type == "ldap" {
            has_ldap = true;
        } else if provider_type == "oidc" {
            oidc_providers.push(PublicAuthProvider { id, name });
        } else if provider_type == "saml" {
            saml_providers.push(PublicAuthProvider { id, name });
        }
    }

    let enforce_sso_for_non_admins = state
        .get_security_policy()
        .await
        .map(|p| p.enforce_sso_for_non_admins)
        .unwrap_or(false);

    Ok(Json(PublicAuthProvidersResponse {
        has_ldap,
        enforce_sso_for_non_admins,
        oidc_providers,
        saml_providers,
    }))
}

fn derive_redirect_uri(
    headers: &HeaderMap,
    provider_id: &str,
    configured: &str,
    public_base_url: Option<&str>,
) -> String {
    let trimmed = configured.trim();
    if !trimmed.is_empty() {
        return trimmed.to_string();
    }
    if let Some(base) = public_base_url.map(str::trim).filter(|s| !s.is_empty()) {
        return format!(
            "{}/custom-api/auth/oidc/{provider_id}/callback",
            base.trim_end_matches('/')
        );
    }
    let proto = headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.split(',').next().unwrap_or("http").trim())
        .filter(|s| matches!(*s, "http" | "https"))
        .unwrap_or("http");
    let host = headers
        .get("x-forwarded-host")
        .or_else(|| headers.get("host"))
        .and_then(|v| v.to_str().ok())
        .map(|s| s.split(',').next().unwrap_or("localhost").trim())
        .unwrap_or("localhost");
    format!("{proto}://{host}/custom-api/auth/oidc/{provider_id}/callback")
}

fn oidc_http_client(
    state: &AppState,
    ca_cert_pem: &str,
    timeout: Duration,
) -> ApiResult<reqwest::Client> {
    if ca_cert_pem.trim().is_empty() {
        Ok(state.http.clone())
    } else {
        build_reqwest_client(&state.config, Some(ca_cert_pem), timeout)
            .map_err(|e| ApiError::UpstreamAuth(format!("OIDC TLS configuration error: {e}")))
    }
}

async fn fetch_oidc_discovery(
    state: &AppState,
    issuer_url: &str,
    ca_cert_pem: &str,
) -> ApiResult<Value> {
    let issuer = issuer_url.trim().trim_end_matches('/');
    let discovery_url = format!("{issuer}/.well-known/openid-configuration");
    let validated_url =
        validate_outbound_url(&discovery_url, state.config.allow_unsafe_outbound_urls)
            .await
            .map_err(|e| ApiError::UpstreamAuth(format!("OIDC discovery blocked: {e}")))?;
    let client = oidc_http_client(state, ca_cert_pem, Duration::from_secs(10))?;
    let resp = client
        .get(validated_url)
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .map_err(|e| ApiError::UpstreamAuth(format!("OIDC discovery failed: {e}")))?;
    if !resp.status().is_success() {
        return Err(ApiError::UpstreamAuth(format!(
            "OIDC discovery endpoint returned HTTP {}.",
            resp.status()
        )));
    }
    resp.json::<Value>()
        .await
        .map_err(|e| ApiError::UpstreamAuth(format!("Invalid OIDC discovery document: {e}")))
}

pub(crate) fn sso_error_redirect(msg: &str) -> Redirect {
    let encoded: String = form_urlencoded::byte_serialize(msg.chars().take(240).collect::<String>().as_bytes()).collect();
    Redirect::to(&format!("/login?sso_error={encoded}"))
}

/// GET /custom-api/auth/oidc/{id}/login (public)
pub async fn oidc_login_start(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(query): Query<OidcLoginQuery>,
) -> Redirect {
    let actor_ip = extract_client_ip(&headers);
    let rate_ip = if actor_ip.is_empty() { "unknown" } else { actor_ip.as_str() };
    if state
        .rate_limiter
        .check_rate(
            &format!("auth:{rate_ip}"),
            state.config.auth_rate_limit_per_min,
            Duration::from_secs(60),
        )
        .is_err()
    {
        return sso_error_redirect("Too many SSO login attempts. Please wait a moment and try again.");
    }
    let row: Option<EnabledProviderRow> = sqlx::query_as(
        r#"
        SELECT id, name, config, secret_encrypted
        FROM guac_ui_identity_providers
        WHERE id = $1 AND enabled = TRUE AND provider_type = 'oidc'
        "#,
    )
    .bind(&id)
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten();

    let Some(row) = row else {
        return sso_error_redirect("OIDC provider not found or disabled.");
    };
    let cfg: IdentityProviderConfig = match serde_json::from_value(row.config) {
        Ok(c) => c,
        Err(_) => return sso_error_redirect("OIDC provider configuration is invalid."),
    };
    if cfg.client_id.trim().is_empty() {
        return sso_error_redirect("OIDC provider is missing a Client ID.");
    }

    let discovery = match fetch_oidc_discovery(&state, &cfg.issuer_url, &cfg.ca_cert_pem).await {
        Ok(d) => d,
        Err(err) => return sso_error_redirect(&err.to_string()),
    };
    let Some(auth_endpoint) = discovery.get("authorization_endpoint").and_then(Value::as_str) else {
        return sso_error_redirect("OIDC discovery document missing authorization_endpoint.");
    };

    let state_param = random_token_b64();
    let nonce = random_token_b64();
    let code_verifier = random_token_b64();
    let code_challenge = compute_pkce_s256_challenge(&code_verifier);
    let redirect_uri = derive_redirect_uri(
        &headers,
        &row.id,
        &cfg.redirect_uri,
        state.config.public_base_url.as_deref(),
    );
    let return_to = sanitize_return_to(query.from.as_deref());
    let expires_at = Utc::now() + ChronoDuration::minutes(5);

    let _ = sqlx::query("DELETE FROM guac_ui_oidc_states WHERE expires_at < NOW()")
        .execute(&state.db)
        .await;

    if let Err(err) = sqlx::query(
        r#"
        INSERT INTO guac_ui_oidc_states (
            state, provider_id, code_verifier, nonce, redirect_uri, return_to, expires_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        "#,
    )
    .bind(&state_param)
    .bind(&row.id)
    .bind(&code_verifier)
    .bind(&nonce)
    .bind(&redirect_uri)
    .bind(&return_to)
    .bind(expires_at)
    .execute(&state.db)
    .await
    {
        tracing::error!(error = %err, "Failed to persist OIDC state");
        return sso_error_redirect("Unable to initiate SSO login session.");
    }

    let mut auth_url = match Url::parse(auth_endpoint) {
        Ok(u) => u,
        Err(_) => return sso_error_redirect("Invalid OIDC authorization endpoint URL."),
    };
    auth_url
        .query_pairs_mut()
        .append_pair("response_type", "code")
        .append_pair("client_id", cfg.client_id.trim())
        .append_pair("redirect_uri", &redirect_uri)
        .append_pair("scope", "openid profile email groups")
        .append_pair("state", &state_param)
        .append_pair("nonce", &nonce)
        .append_pair("code_challenge", &code_challenge)
        .append_pair("code_challenge_method", "S256");

    Redirect::to(auth_url.as_str())
}

fn is_allowed_oidc_alg(alg: Algorithm) -> bool {
    matches!(
        alg,
        Algorithm::RS256
            | Algorithm::RS384
            | Algorithm::RS512
            | Algorithm::PS256
            | Algorithm::PS384
            | Algorithm::PS512
            | Algorithm::ES256
            | Algorithm::ES384
    )
}

fn select_jwk<'a>(jwks: &'a JwkSet, kid: Option<&str>) -> Option<&'a Jwk> {
    if let Some(k) = kid {
        jwks.find(k)
    } else if jwks.keys.len() == 1 {
        jwks.keys.first()
    } else {
        None
    }
}

async fn verify_id_token(
    state: &AppState,
    ca_cert_pem: &str,
    id_token: &str,
    jwks_uri: &str,
    expected_issuer: &str,
    expected_client_id: &str,
    expected_nonce: &str,
) -> ApiResult<Value> {
    let header = decode_header(id_token)
        .map_err(|e| ApiError::Unauthorized(format!("Malformed ID token header: {e}")))?;
    if !is_allowed_oidc_alg(header.alg) {
        return Err(ApiError::Unauthorized(format!(
            "Unsupported ID token signing algorithm: {:?}",
            header.alg
        )));
    }

    let client = oidc_http_client(state, ca_cert_pem, Duration::from_secs(10))?;
    let jwks_resp = client
        .get(jwks_uri)
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .map_err(|e| ApiError::UpstreamAuth(format!("Failed to fetch JWKS: {e}")))?;
    if !jwks_resp.status().is_success() {
        return Err(ApiError::UpstreamAuth(format!(
            "JWKS endpoint returned HTTP {}.",
            jwks_resp.status()
        )));
    }
    let jwks: JwkSet = jwks_resp
        .json()
        .await
        .map_err(|e| ApiError::UpstreamAuth(format!("Malformed JWKS JSON: {e}")))?;
    let jwk = select_jwk(&jwks, header.kid.as_deref())
        .ok_or_else(|| ApiError::Unauthorized("No matching signing key found in JWKS.".into()))?;
    let decoding_key = DecodingKey::from_jwk(jwk)
        .map_err(|e| ApiError::Unauthorized(format!("Invalid JWK key material: {e}")))?;

    let mut validation = Validation::new(header.alg);
    validation.set_audience(&[expected_client_id]);
    validation.set_issuer(&[expected_issuer, expected_issuer.trim_end_matches('/')]);

    let token_data = decode::<Value>(id_token, &decoding_key, &validation)
        .map_err(|e| ApiError::Unauthorized(format!("ID token verification failed: {e}")))?;

    let claims = token_data.claims;
    let token_nonce = claims.get("nonce").and_then(Value::as_str).unwrap_or("");
    if token_nonce != expected_nonce {
        return Err(ApiError::Unauthorized("ID token nonce mismatch.".into()));
    }
    Ok(claims)
}

/// GET /custom-api/auth/oidc/{id}/callback (public)
pub async fn oidc_callback(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(query): Query<OidcCallbackQuery>,
) -> Redirect {
    let actor_ip = extract_client_ip(&headers);
    let rate_ip = if actor_ip.is_empty() { "unknown" } else { actor_ip.as_str() };
    if state
        .rate_limiter
        .check_rate(
            &format!("auth:{rate_ip}"),
            state.config.auth_rate_limit_per_min,
            Duration::from_secs(60),
        )
        .is_err()
    {
        return sso_error_redirect("Too many SSO login attempts. Please wait a moment and try again.");
    }
    if let Some(err) = query.error {
        let msg = query
            .error_description
            .unwrap_or_else(|| format!("Identity provider returned error: {err}"));
        return sso_error_redirect(&msg);
    }

    let (Some(code), Some(state_param)) = (query.code, query.state) else {
        return sso_error_redirect("Missing authorization code or state parameter.");
    };

    let consumed: Option<ConsumedOidcState> = sqlx::query_as(
        r#"
        DELETE FROM guac_ui_oidc_states
        WHERE state = $1
          AND provider_id = $2
          AND expires_at > NOW()
        RETURNING code_verifier, nonce, redirect_uri, return_to
        "#,
    )
    .bind(&state_param)
    .bind(&id)
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten();

    let Some(oidc_state) = consumed else {
        return sso_error_redirect("SSO login session expired or already used. Please try again.");
    };

    let row: Option<EnabledProviderRow> = sqlx::query_as(
        r#"
        SELECT id, name, config, secret_encrypted
        FROM guac_ui_identity_providers
        WHERE id = $1 AND enabled = TRUE AND provider_type = 'oidc'
        "#,
    )
    .bind(&id)
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten();

    let Some(row) = row else {
        return sso_error_redirect("OIDC provider not found or disabled.");
    };
    let cfg: IdentityProviderConfig = match serde_json::from_value(row.config) {
        Ok(c) => c,
        Err(_) => return sso_error_redirect("Invalid OIDC provider configuration."),
    };
    let client_secret = match decrypt_secret_with_config(&state.config, &row.secret_encrypted) {
        Ok(s) => s,
        Err(_) => return sso_error_redirect("Unable to decrypt OIDC client secret."),
    };

    state.metrics.inc_auth_attempt();
    let discovery = match fetch_oidc_discovery(&state, &cfg.issuer_url, &cfg.ca_cert_pem).await {
        Ok(d) => d,
        Err(err) => return sso_error_redirect(&err.to_string()),
    };
    let Some(token_endpoint) = discovery.get("token_endpoint").and_then(Value::as_str) else {
        return sso_error_redirect("OIDC discovery document missing token_endpoint.");
    };
    let jwks_uri = if !cfg.jwks_url.trim().is_empty() {
        cfg.jwks_url.trim().to_string()
    } else if let Some(u) = discovery.get("jwks_uri").and_then(Value::as_str) {
        u.to_string()
    } else {
        return sso_error_redirect("OIDC discovery document missing jwks_uri.");
    };
    let expected_issuer = discovery
        .get("issuer")
        .and_then(Value::as_str)
        .unwrap_or(cfg.issuer_url.trim());

    let mut form_params = vec![
        ("grant_type", "authorization_code"),
        ("code", code.as_str()),
        ("redirect_uri", oidc_state.redirect_uri.as_str()),
        ("client_id", cfg.client_id.trim()),
        ("code_verifier", oidc_state.code_verifier.as_str()),
    ];
    if !client_secret.is_empty() {
        form_params.push(("client_secret", client_secret.as_str()));
    }

    let oidc_client = match oidc_http_client(&state, &cfg.ca_cert_pem, Duration::from_secs(15)) {
        Ok(c) => c,
        Err(err) => return sso_error_redirect(&err.to_string()),
    };
    let token_resp = match oidc_client
        .post(token_endpoint)
        .timeout(Duration::from_secs(15))
        .form(&form_params)
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r,
        Ok(r) => {
            state.metrics.inc_auth_failure();
            tracing::warn!(provider = %row.name, status = %r.status(), "OIDC token exchange rejected");
            record_audit_event(
                &state,
                "AUTH_LOGIN_FAILED",
                "unknown",
                &actor_ip,
                "auth",
                &row.name,
                "OIDC token exchange failed",
                json!({ "provider": row.name, "httpStatus": r.status().as_u16() }),
            )
            .await;
            return sso_error_redirect("OIDC token exchange failed. Check client ID, secret, and redirect URI.");
        }
        Err(err) => {
            tracing::warn!(provider = %row.name, error = %err, "OIDC token endpoint unreachable");
            return sso_error_redirect("Failed to reach OIDC token endpoint.");
        }
    };

    let token_json: Value = match token_resp.json().await {
        Ok(v) => v,
        Err(_) => return sso_error_redirect("Malformed JSON from OIDC token endpoint."),
    };
    let Some(id_token) = token_json.get("id_token").and_then(Value::as_str) else {
        return sso_error_redirect("OIDC token response did not contain an id_token.");
    };

    let claims = match verify_id_token(
        &state,
        &cfg.ca_cert_pem,
        id_token,
        &jwks_uri,
        expected_issuer,
        cfg.client_id.trim(),
        &oidc_state.nonce,
    )
    .await
    {
        Ok(c) => c,
        Err(err) => {
            state.metrics.inc_auth_failure();
            tracing::warn!(provider = %row.name, error = %err, "OIDC ID token verification failed");
            record_audit_event(
                &state,
                "AUTH_LOGIN_FAILED",
                "unknown",
                &actor_ip,
                "auth",
                &row.name,
                "OIDC ID token verification failed",
                json!({ "provider": row.name }),
            )
            .await;
            return sso_error_redirect(&err.to_string());
        }
    };

    let (mut username, mut full_name, mut email, mut groups) =
        extract_oidc_claims(&claims, &cfg.username_claim, &cfg.groups_claim);

    // Optional userinfo enrichment if username or groups are absent from ID token.
    if (username.is_none() || groups.is_empty())
        && discovery.get("userinfo_endpoint").and_then(Value::as_str).is_some()
        && let (Some(userinfo_url), Some(access_token)) = (
            discovery.get("userinfo_endpoint").and_then(Value::as_str),
            token_json.get("access_token").and_then(Value::as_str),
        )
            && let Ok(ui_resp) = oidc_client
                .get(userinfo_url)
                .bearer_auth(access_token)
                .timeout(Duration::from_secs(10))
                .send()
                .await
                && ui_resp.status().is_success()
                    && let Ok(ui_claims) = ui_resp.json::<Value>().await {
                        let (u2, fn2, em2, g2) =
                            extract_oidc_claims(&ui_claims, &cfg.username_claim, &cfg.groups_claim);
                        if username.is_none() {
                            username = u2;
                        }
                        if full_name.is_none() {
                            full_name = fn2;
                        }
                        if email.is_none() {
                            email = em2;
                        }
                        if groups.is_empty() {
                            groups = g2;
                        }
                    }

    let Some(username) = username else {
        return sso_error_redirect("OIDC token did not provide a usable username claim.");
    };

    if let Err(err) = jit_provision_user_and_groups(
        &state,
        &row.id,
        cfg.reconcile_groups,
        &username,
        full_name.as_deref(),
        email.as_deref(),
        &groups,
    )
    .await
    {
        tracing::error!(error = %err, username = %username, "OIDC JIT provisioning failed");
        return sso_error_redirect("Failed to provision user account from OIDC.");
    }

    let auth_json = match mint_guacamole_token_for_user(&state, &username, &actor_ip).await {
        Ok(a) => a,
        Err(err) => return sso_error_redirect(&err.to_string()),
    };

    let serialized = match serde_json::to_string(&auth_json) {
        Ok(s) => s,
        Err(_) => return sso_error_redirect("Failed to serialize SSO session payload."),
    };
    let encrypted = match encrypt_secret(&state.config.vault_key, &serialized) {
        Ok(e) => e,
        Err(_) => return sso_error_redirect("Failed to protect SSO login ticket."),
    };

    let ticket = random_token_b64();
    let expires_at = Utc::now() + ChronoDuration::seconds(60);
    let _ = sqlx::query("DELETE FROM guac_ui_oidc_tickets WHERE expires_at < NOW()")
        .execute(&state.db)
        .await;

    if let Err(err) = sqlx::query(
        r#"
        INSERT INTO guac_ui_oidc_tickets (
            ticket, auth_payload_encrypted, username, provider_name, expires_at
        )
        VALUES ($1, $2, $3, $4, $5)
        "#,
    )
    .bind(&ticket)
    .bind(&encrypted)
    .bind(&username)
    .bind(&row.name)
    .bind(expires_at)
    .execute(&state.db)
    .await
    {
        tracing::error!(error = %err, "Failed to persist OIDC login ticket");
        return sso_error_redirect("Failed to create SSO handoff ticket.");
    }

    let encoded_from: String =
        form_urlencoded::byte_serialize(oidc_state.return_to.as_bytes()).collect();
    Redirect::to(&format!("/login?sso_ticket={ticket}&from={encoded_from}"))
}

/// POST /custom-api/auth/oidc/exchange (public — atomically redeems a 60s one-time ticket)
pub async fn oidc_exchange_ticket(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<OidcExchangeRequest>,
) -> ApiResult<Json<Value>> {
    let actor_ip = extract_client_ip(&headers);
    let rate_ip = if actor_ip.is_empty() { "unknown" } else { actor_ip.as_str() };
    if let Err(retry_after_secs) = state.rate_limiter.check_rate(
        &format!("auth:{rate_ip}"),
        state.config.auth_rate_limit_per_min,
        Duration::from_secs(60),
    ) {
        return Err(ApiError::TooManyRequests {
            message: format!(
                "Too many SSO login attempts. Please wait {retry_after_secs} seconds and try again."
            ),
            retry_after_secs,
        });
    }
    let ticket = payload.ticket.trim();
    if ticket.is_empty() || ticket.len() > 256 {
        return Err(ApiError::BadRequest("Invalid SSO ticket.".into()));
    }

    let row: Option<(String, String, String)> = sqlx::query_as(
        r#"
        DELETE FROM guac_ui_oidc_tickets
        WHERE ticket = $1 AND expires_at > NOW()
        RETURNING auth_payload_encrypted, username, provider_name
        "#,
    )
    .bind(ticket)
    .fetch_optional(&state.db)
    .await?;

    let (encrypted, username, provider_name) = row.ok_or_else(|| {
        ApiError::Unauthorized("SSO login ticket is invalid or expired.".into())
    })?;

    let raw_json = decrypt_secret_with_config(&state.config, &encrypted)?;
    let auth_json: Value = serde_json::from_str(&raw_json)
        .map_err(|_| ApiError::Internal("Corrupted SSO ticket payload.".into()))?;
    if is_user_disabled_in_db(&state.db, &username).await? {
        if let Some(tok) = auth_json.get("authToken").and_then(Value::as_str) {
            let revoke_url = format!("{}/api/tokens/{tok}", state.config.guacamole_url);
            let _ = state.http.delete(&revoke_url).send().await;
        }
        return Err(ApiError::AccountDisabled(
            "This user account has been disabled.".into(),
        ));
    }
    let ds = auth_json
        .get("dataSource")
        .and_then(Value::as_str)
        .unwrap_or("");

    record_audit_event(
        &state,
        "AUTH_LOGIN_SUCCESS",
        &username,
        &actor_ip,
        "auth",
        ds,
        "User authenticated via SSO",
        json!({
            "dataSource": ds,
            "provider": provider_name,
            "authMethod": "sso",
        }),
    )
    .await;

    Ok(Json(auth_json))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escapes_ldap_filter_values_per_rfc4515() {
        assert_eq!(escape_ldap_filter_value("alice"), "alice");
        assert_eq!(
            escape_ldap_filter_value("a*(b)\\c\0"),
            "a\\2a\\28b\\29\\5cc\\00"
        );
    }

    #[test]
    fn computes_pkce_s256_rfc7636_vector() {
        // RFC 7636 Appendix B test vector
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        assert_eq!(
            compute_pkce_s256_challenge(verifier),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
    }

    #[test]
    fn extracts_oidc_claims_with_custom_and_fallback_keys() {
        let claims = json!({
            "sub": "12345",
            "preferred_username": "jdoe",
            "name": "Jane Doe",
            "email": "jdoe@example.com",
            "realm_roles": ["bastion-auditors", "engineering"]
        });
        let (u, name, email, groups) = extract_oidc_claims(&claims, "", "realm_roles");
        assert_eq!(u.as_deref(), Some("jdoe"));
        assert_eq!(name.as_deref(), Some("Jane Doe"));
        assert_eq!(email.as_deref(), Some("jdoe@example.com"));
        assert_eq!(groups, vec!["bastion-auditors", "engineering"]);

        let (u_custom, _, _, g_default) = extract_oidc_claims(&claims, "email", "");
        assert_eq!(u_custom.as_deref(), Some("jdoe@example.com"));
        assert!(g_default.is_empty());
    }

    #[test]
    fn sanitizes_return_to_preventing_open_redirects() {
        assert_eq!(sanitize_return_to(Some("/settings/security")), "/settings/security");
        assert_eq!(sanitize_return_to(Some("//evil.com")), "/");
        assert_eq!(sanitize_return_to(Some("https://evil.com")), "/");
        assert_eq!(sanitize_return_to(None), "/");
    }
}
