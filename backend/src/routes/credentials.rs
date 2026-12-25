use std::collections::HashMap;

use aes_gcm::{
    AeadCore, Aes256Gcm, Nonce,
    aead::{Aead, KeyInit, OsRng},
};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
};
use base64::{Engine as _, engine::general_purpose::STANDARD as B64};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use sqlx::{FromRow, Postgres, Transaction};
use uuid::Uuid;

use crate::{
    auth::{AuthenticatedUser, VaultManageUser, extract_client_ip},
    error::{ApiError, ApiResult},
    models::{CredentialBindingsResponse, SharedCredentialDto, UpsertCredentialRequest},
    routes::audit::record_audit_event,
    state::AppState,
};

/// Returns true if `user` is allowed to view metadata and bind a Shared Account to connections.
pub fn user_can_use_credential(
    user: &AuthenticatedUser,
    visibility: &str,
    created_by: Option<&str>,
    allowed_users: &[String],
    allowed_groups: &[String],
) -> bool {
    if user.is_admin {
        return true;
    }
    if visibility != "restricted" {
        return true;
    }
    if created_by.is_some_and(|owner| owner.eq_ignore_ascii_case(&user.username)) {
        return true;
    }
    if allowed_users
        .iter()
        .any(|u| u.eq_ignore_ascii_case(&user.username))
    {
        return true;
    }
    allowed_groups
        .iter()
        .any(|ag| user.groups.iter().any(|ug| ug.eq_ignore_ascii_case(ag)))
}

/// Returns true if `user` is allowed to edit/rotate/delete a Shared Account.
/// Restricted accounts can only be modified or deleted by system admins or their creator.
pub fn user_can_manage_credential(
    user: &AuthenticatedUser,
    visibility: &str,
    created_by: Option<&str>,
) -> bool {
    if user.is_admin {
        return true;
    }
    if visibility != "restricted" {
        return true;
    }
    created_by.is_some_and(|owner| owner.eq_ignore_ascii_case(&user.username))
}

const ENC_PREFIX: &str = "enc:v1:";

/// Reserved connection parameter key sent by the UI when linking a connection to a Shared Account.
/// The gateway resolves and injects the underlying credentials and strips this sentinel key
/// before forwarding the payload to Apache Guacamole.
pub const CREDENTIAL_SENTINEL_PARAM: &str = "__credential_id";

/// Encrypt a credential secret at rest using AES-256-GCM with a random 96-bit CSPRNG nonce.
pub fn encrypt_secret(key: &[u8; 32], plaintext: &str) -> Result<String, ApiError> {
    if plaintext.is_empty() {
        return Ok(String::new());
    }
    let cipher = Aes256Gcm::new_from_slice(key)
        .map_err(|_| ApiError::Internal("Invalid vault encryption key length".into()))?;

    let nonce = Aes256Gcm::generate_nonce(&mut OsRng);

    let ciphertext = cipher
        .encrypt(&nonce, plaintext.as_bytes())
        .map_err(|_| ApiError::Internal("Failed to encrypt shared credential secret".into()))?;

    let mut combined = Vec::with_capacity(12 + ciphertext.len());
    combined.extend_from_slice(nonce.as_slice());
    combined.extend_from_slice(&ciphertext);
    Ok(format!("{ENC_PREFIX}{}", B64.encode(combined)))
}

/// Decrypt an AES-256-GCM encrypted credential secret stored in `guac_ui_credentials`.
pub fn decrypt_secret(key: &[u8; 32], stored: &str) -> Result<String, ApiError> {
    if stored.is_empty() {
        return Ok(String::new());
    }
    let encoded = stored
        .strip_prefix(ENC_PREFIX)
        .ok_or_else(|| ApiError::Internal("Unsupported credential secret format".into()))?;
    let raw = B64
        .decode(encoded)
        .map_err(|_| ApiError::Internal("Corrupted credential secret encoding".into()))?;
    if raw.len() <= 12 {
        return Err(ApiError::Internal(
            "Corrupted credential secret payload".into(),
        ));
    }
    let (nonce_bytes, ciphertext) = raw.split_at(12);
    let cipher = Aes256Gcm::new_from_slice(key)
        .map_err(|_| ApiError::Internal("Invalid vault encryption key length".into()))?;
    let plain_bytes = cipher
        .decrypt(Nonce::from_slice(nonce_bytes), ciphertext)
        .map_err(|_| {
            ApiError::Internal(
                "Unable to decrypt shared credential secret (check CREDENTIAL_VAULT_KEY)".into(),
            )
        })?;
    String::from_utf8(plain_bytes)
        .map_err(|_| ApiError::Internal("Decrypted credential secret is not valid UTF-8".into()))
}

/// Decrypt using `primary`, falling back to `previous` during zero-downtime vault key rotation.
pub fn decrypt_secret_with_fallback(
    primary: &[u8; 32],
    previous: Option<&[u8; 32]>,
    stored: &str,
) -> Result<String, ApiError> {
    match decrypt_secret(primary, stored) {
        Ok(plain) => Ok(plain),
        Err(err) => {
            if let Some(prev) = previous {
                decrypt_secret(prev, stored)
            } else {
                Err(err)
            }
        }
    }
}

/// Decrypt a stored vault secret using the active config (`CREDENTIAL_VAULT_KEY` + optional previous key).
pub fn decrypt_secret_with_config(
    cfg: &crate::config::Config,
    stored: &str,
) -> Result<String, ApiError> {
    decrypt_secret_with_fallback(&cfg.vault_key, cfg.vault_key_previous.as_ref(), stored)
}

/// Re-encrypt every encrypted secret field across all vault tables from
/// `CREDENTIAL_VAULT_KEY_PREVIOUS` (or current key) to `CREDENTIAL_VAULT_KEY`.
pub async fn run_reencrypt_vault_cli(
    db: &sqlx::PgPool,
    cfg: &crate::config::Config,
) -> Result<(), Box<dyn std::error::Error>> {
    if !cfg.vault_key_explicit {
        return Err("CREDENTIAL_VAULT_KEY must be explicitly set before running reencrypt-vault.".into());
    }
    let mut tx = db.begin().await?;
    let mut creds_updated = 0usize;
    let mut idps_updated = 0usize;
    let mut sinks_updated = 0usize;
    let mut tickets_updated = 0usize;

    let cred_rows: Vec<(String, String, String, String)> = sqlx::query_as(
        "SELECT id, secret_password, secret_priv_key, secret_passphrase FROM guac_ui_credentials",
    )
    .fetch_all(&mut *tx)
    .await?;
    for (id, pw_enc, pk_enc, pp_enc) in cred_rows {
        let pw = encrypt_secret(&cfg.vault_key, &decrypt_secret_with_config(cfg, &pw_enc)?)?;
        let pk = encrypt_secret(&cfg.vault_key, &decrypt_secret_with_config(cfg, &pk_enc)?)?;
        let pp = encrypt_secret(&cfg.vault_key, &decrypt_secret_with_config(cfg, &pp_enc)?)?;
        sqlx::query(
            "UPDATE guac_ui_credentials SET secret_password = $2, secret_priv_key = $3, secret_passphrase = $4, updated_at = NOW() WHERE id = $1",
        )
        .bind(&id)
        .bind(&pw)
        .bind(&pk)
        .bind(&pp)
        .execute(&mut *tx)
        .await?;
        creds_updated += 1;
    }

    let idp_rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT id, secret_encrypted FROM guac_ui_identity_providers WHERE secret_encrypted <> ''",
    )
    .fetch_all(&mut *tx)
    .await?;
    for (id, sec_enc) in idp_rows {
        let reenc = encrypt_secret(&cfg.vault_key, &decrypt_secret_with_config(cfg, &sec_enc)?)?;
        sqlx::query(
            "UPDATE guac_ui_identity_providers SET secret_encrypted = $2, updated_at = NOW() WHERE id = $1",
        )
        .bind(&id)
        .bind(&reenc)
        .execute(&mut *tx)
        .await?;
        idps_updated += 1;
    }

    let sink_rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT id, secret_encrypted FROM guac_ui_log_sinks WHERE secret_encrypted <> ''",
    )
    .fetch_all(&mut *tx)
    .await?;
    for (id, sec_enc) in sink_rows {
        let reenc = encrypt_secret(&cfg.vault_key, &decrypt_secret_with_config(cfg, &sec_enc)?)?;
        sqlx::query(
            "UPDATE guac_ui_log_sinks SET secret_encrypted = $2, updated_at = NOW() WHERE id = $1",
        )
        .bind(&id)
        .bind(&reenc)
        .execute(&mut *tx)
        .await?;
        sinks_updated += 1;
    }

    let ticket_rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT ticket, auth_payload_encrypted FROM guac_ui_oidc_tickets WHERE auth_payload_encrypted <> ''",
    )
    .fetch_all(&mut *tx)
    .await?;
    for (ticket, payload_enc) in ticket_rows {
        let reenc = encrypt_secret(&cfg.vault_key, &decrypt_secret_with_config(cfg, &payload_enc)?)?;
        sqlx::query(
            "UPDATE guac_ui_oidc_tickets SET auth_payload_encrypted = $2 WHERE ticket = $1",
        )
        .bind(&ticket)
        .bind(&reenc)
        .execute(&mut *tx)
        .await?;
        tickets_updated += 1;
    }

    tx.commit().await?;
    tracing::info!(
        credentials = creds_updated,
        identity_providers = idps_updated,
        log_sinks = sinks_updated,
        sso_tickets = tickets_updated,
        "Vault re-encryption complete"
    );
    Ok(())
}

/// Normalize PEM / OpenSSH private keys to LF line endings with a trailing newline
/// (required by libssh2 inside guacd when parsing keys pasted from Windows).
pub fn normalize_private_key(raw: &str) -> String {
    let normalized = raw.replace("\r\n", "\n").replace('\r', "\n");
    let trimmed = normalized.trim();
    if trimmed.is_empty() {
        String::new()
    } else {
        format!("{trimmed}\n")
    }
}

#[derive(FromRow)]
struct CredentialSummaryRow {
    id: String,
    name: String,
    description: String,
    auth_type: String,
    username: String,
    domain: String,
    has_password: bool,
    has_private_key: bool,
    has_passphrase: bool,
    linked_connections: i64,
    visibility: String,
    allowed_users: Vec<String>,
    allowed_groups: Vec<String>,
    created_by: Option<String>,
    updated_by: Option<String>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

impl From<CredentialSummaryRow> for SharedCredentialDto {
    fn from(r: CredentialSummaryRow) -> Self {
        Self {
            id: r.id,
            name: r.name,
            description: r.description,
            auth_type: r.auth_type,
            username: r.username,
            domain: r.domain,
            has_password: r.has_password,
            has_private_key: r.has_private_key,
            has_passphrase: r.has_passphrase,
            linked_connections: r.linked_connections,
            visibility: r.visibility,
            allowed_users: r.allowed_users,
            allowed_groups: r.allowed_groups,
            created_by: r.created_by,
            updated_by: r.updated_by,
            created_at: r.created_at.timestamp_millis(),
            updated_at: r.updated_at.timestamp_millis(),
        }
    }
}

#[derive(FromRow)]
struct CredentialSecretRow {
    id: String,
    name: String,
    auth_type: String,
    username: String,
    domain: String,
    secret_password: String,
    secret_priv_key: String,
    secret_passphrase: String,
    visibility: String,
    allowed_users: Vec<String>,
    allowed_groups: Vec<String>,
    created_by: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ResolvedSharedCredential {
    pub id: String,
    pub name: String,
    pub auth_type: String,
    pub username: String,
    pub domain: String,
    pub password: String,
    pub private_key: String,
    pub passphrase: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BindingsQuery {
    #[serde(default)]
    pub data_source: String,
}

/// GET /custom-api/credentials
/// Lists shared account metadata filtered by per-credential ACL (never returns raw secrets).
pub async fn list_credentials(
    State(state): State<AppState>,
    VaultManageUser(user): VaultManageUser,
) -> ApiResult<Json<Vec<SharedCredentialDto>>> {
    let rows: Vec<CredentialSummaryRow> = sqlx::query_as(
        r#"
        SELECT c.id,
               c.name,
               c.description,
               c.auth_type,
               c.username,
               c.domain,
               (c.secret_password <> '') AS has_password,
               (c.secret_priv_key <> '') AS has_private_key,
               (c.secret_passphrase <> '') AS has_passphrase,
               COUNT(b.connection_id)::bigint AS linked_connections,
               c.visibility,
               c.allowed_users,
               c.allowed_groups,
               c.created_by,
               c.updated_by,
               c.created_at,
               c.updated_at
        FROM guac_ui_credentials c
        LEFT JOIN guac_ui_connection_credentials b
               ON b.credential_id = c.id
        GROUP BY c.id
        ORDER BY c.updated_at DESC
        "#,
    )
    .fetch_all(&state.db)
    .await?;

    let filtered = rows
        .into_iter()
        .filter(|r| {
            user_can_use_credential(
                &user,
                &r.visibility,
                r.created_by.as_deref(),
                &r.allowed_users,
                &r.allowed_groups,
            )
        })
        .map(Into::into)
        .collect();

    Ok(Json(filtered))
}

/// GET /custom-api/credentials/bindings?dataSource=postgresql
pub async fn list_credential_bindings(
    State(state): State<AppState>,
    VaultManageUser(user): VaultManageUser,
    Query(query): Query<BindingsQuery>,
) -> ApiResult<Json<CredentialBindingsResponse>> {
    let ds = if query.data_source.trim().is_empty() {
        user.data_source.as_str()
    } else {
        query.data_source.trim()
    };

    let rows: Vec<(String, String)> = sqlx::query_as(
        r#"
        SELECT connection_id, credential_id
        FROM guac_ui_connection_credentials
        WHERE data_source = $1
        "#,
    )
    .bind(ds)
    .fetch_all(&state.db)
    .await?;

    let mut bindings = HashMap::with_capacity(rows.len());
    for (conn_id, cred_id) in rows {
        bindings.insert(conn_id, cred_id);
    }

    Ok(Json(CredentialBindingsResponse { bindings }))
}

async fn fetch_credential_summary(
    state: &AppState,
    id: &str,
) -> Result<SharedCredentialDto, ApiError> {
    let row: Option<CredentialSummaryRow> = sqlx::query_as(
        r#"
        SELECT c.id,
               c.name,
               c.description,
               c.auth_type,
               c.username,
               c.domain,
               (c.secret_password <> '') AS has_password,
               (c.secret_priv_key <> '') AS has_private_key,
               (c.secret_passphrase <> '') AS has_passphrase,
               COUNT(b.connection_id)::bigint AS linked_connections,
               c.visibility,
               c.allowed_users,
               c.allowed_groups,
               c.created_by,
               c.updated_by,
               c.created_at,
               c.updated_at
        FROM guac_ui_credentials c
        LEFT JOIN guac_ui_connection_credentials b
               ON b.credential_id = c.id
        WHERE c.id = $1
        GROUP BY c.id
        "#,
    )
    .bind(id)
    .fetch_optional(&state.db)
    .await?;

    row.map(Into::into)
        .ok_or_else(|| ApiError::NotFound(format!("Shared account '{id}' not found.")))
}

/// POST /custom-api/credentials
pub async fn create_credential(
    State(state): State<AppState>,
    headers: HeaderMap,
    VaultManageUser(user): VaultManageUser,
    Json(payload): Json<UpsertCredentialRequest>,
) -> ApiResult<(StatusCode, Json<SharedCredentialDto>)> {
    payload.validate(true)?;

    let id = format!("cred-{}", Uuid::new_v4());
    let auth_type = payload.normalized_auth_type();
    let username = payload.username.trim().to_string();
    let (domain, enc_pw, enc_pk, enc_pp) = if auth_type == "password" {
        let pw = payload.password.as_deref().unwrap_or("");
        (
            payload.domain.trim().to_string(),
            encrypt_secret(&state.config.vault_key, pw)?,
            String::new(),
            String::new(),
        )
    } else {
        let pk = normalize_private_key(payload.private_key.as_deref().unwrap_or(""));
        let pp = payload.passphrase.as_deref().unwrap_or("");
        (
            String::new(),
            String::new(),
            encrypt_secret(&state.config.vault_key, &pk)?,
            encrypt_secret(&state.config.vault_key, pp)?,
        )
    };

    let visibility = payload.normalized_visibility();
    let allowed_users = payload.normalized_allowed_users();
    let allowed_groups = payload.normalized_allowed_groups();

    sqlx::query(
        r#"
        INSERT INTO guac_ui_credentials (
            id, name, description, auth_type, username, domain,
            secret_password, secret_priv_key, secret_passphrase,
            visibility, allowed_users, allowed_groups,
            created_by, updated_by
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $13)
        "#,
    )
    .bind(&id)
    .bind(payload.name.trim())
    .bind(payload.description.trim())
    .bind(&auth_type)
    .bind(&username)
    .bind(&domain)
    .bind(&enc_pw)
    .bind(&enc_pk)
    .bind(&enc_pp)
    .bind(&visibility)
    .bind(&allowed_users)
    .bind(&allowed_groups)
    .bind(&user.username)
    .execute(&state.db)
    .await?;

    let dto = fetch_credential_summary(&state, &id).await?;
    let actor_ip = extract_client_ip(&headers);
    record_audit_event(
        &state,
        "CREDENTIAL_CREATED",
        &user.username,
        &actor_ip,
        "credential",
        &dto.name,
        "Created shared login account",
        json!({
            "credentialId": dto.id,
            "authType": dto.auth_type,
            "username": dto.username,
            "domain": dto.domain,
        }),
    )
    .await;

    tracing::info!(
        user = %user.username,
        credential_id = %dto.id,
        name = %dto.name,
        auth_type = %dto.auth_type,
        "Created shared login account"
    );
    Ok((StatusCode::CREATED, Json(dto)))
}

async fn has_guacamole_connection_table(tx: &mut Transaction<'_, Postgres>) -> Result<bool, sqlx::Error> {
    let exists: bool = sqlx::query_scalar(
        r#"
        SELECT EXISTS (
            SELECT 1
            FROM information_schema.tables
            WHERE table_schema = 'public'
              AND table_name = 'guacamole_connection'
        )
        "#,
    )
    .fetch_one(&mut **tx)
    .await?;
    Ok(exists)
}

async fn upsert_guac_conn_param(
    tx: &mut Transaction<'_, Postgres>,
    conn_id: i32,
    param_name: &str,
    param_value: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        r#"
        INSERT INTO guacamole_connection_parameter (connection_id, parameter_name, parameter_value)
        VALUES ($1, $2, $3)
        ON CONFLICT (connection_id, parameter_name)
        DO UPDATE SET parameter_value = EXCLUDED.parameter_value
        "#,
    )
    .bind(conn_id)
    .bind(param_name)
    .bind(param_value)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn delete_guac_conn_params(
    tx: &mut Transaction<'_, Postgres>,
    conn_id: i32,
    param_names: &[&str],
) -> Result<(), sqlx::Error> {
    sqlx::query(
        r#"
        DELETE FROM guacamole_connection_parameter
        WHERE connection_id = $1
          AND parameter_name = ANY($2)
        "#,
    )
    .bind(conn_id)
    .bind(param_names)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// PUT /custom-api/credentials/{id}
/// Updates a shared account and live-syncs credentials across all linked PostgreSQL connections.
pub async fn update_credential(
    State(state): State<AppState>,
    headers: HeaderMap,
    VaultManageUser(user): VaultManageUser,
    Path(id): Path<String>,
    Json(payload): Json<UpsertCredentialRequest>,
) -> ApiResult<Json<SharedCredentialDto>> {
    payload.validate(false)?;

    let mut tx = state.db.begin().await?;

    let existing: Option<CredentialSecretRow> = sqlx::query_as(
        r#"
        SELECT id, name, auth_type, username, domain,
               secret_password, secret_priv_key, secret_passphrase,
               visibility, allowed_users, allowed_groups, created_by
        FROM guac_ui_credentials
        WHERE id = $1
        FOR UPDATE
        "#,
    )
    .bind(&id)
    .fetch_optional(&mut *tx)
    .await?;

    let existing = existing
        .ok_or_else(|| ApiError::NotFound(format!("Shared account '{id}' not found.")))?;

    if !user_can_manage_credential(&user, &existing.visibility, existing.created_by.as_deref()) {
        return Err(ApiError::Forbidden(
            "Only an administrator or the owner can modify this restricted shared account.".into(),
        ));
    }

    let auth_type = payload.normalized_auth_type();
    let username = payload.username.trim().to_string();
    let key = &state.config.vault_key;

    let (domain, final_pw, final_pk, final_pp) = if auth_type == "password" {
        let pw = match payload.password.as_deref() {
            Some(s) if !s.is_empty() => s.to_string(),
            _ if existing.auth_type == "password" => {
                decrypt_secret_with_config(&state.config, &existing.secret_password)?
            }
            _ => {
                return Err(ApiError::BadRequest(
                    "Password is required when switching authentication type to password.".into(),
                ));
            }
        };
        if pw.is_empty() {
            return Err(ApiError::BadRequest("Password cannot be empty.".into()));
        }
        (
            payload.domain.trim().to_string(),
            pw,
            String::new(),
            String::new(),
        )
    } else {
        let pk = match payload.private_key.as_deref() {
            Some(s) if !s.trim().is_empty() => normalize_private_key(s),
            _ if existing.auth_type == "ssh-key" => {
                decrypt_secret_with_config(&state.config, &existing.secret_priv_key)?
            }
            _ => {
                return Err(ApiError::BadRequest(
                    "SSH private key is required when switching authentication type to SSH key."
                        .into(),
                ));
            }
        };
        if pk.is_empty() {
            return Err(ApiError::BadRequest(
                "SSH private key cannot be empty.".into(),
            ));
        }
        let pp = if payload.clear_passphrase {
            String::new()
        } else if let Some(s) = payload.passphrase.as_deref() {
            if !s.is_empty() {
                s.to_string()
            } else if existing.auth_type == "ssh-key" {
                decrypt_secret_with_config(&state.config, &existing.secret_passphrase)?
            } else {
                String::new()
            }
        } else if existing.auth_type == "ssh-key" {
            decrypt_secret_with_config(&state.config, &existing.secret_passphrase)?
        } else {
            String::new()
        };
        (String::new(), String::new(), pk, pp)
    };

    // Check and live-sync linked JDBC connections inside the same transaction.
    let conn_ds = &state.config.connection_data_source;
    let mut synced_count = 0usize;
    if has_guacamole_connection_table(&mut tx).await? {
        let linked: Vec<(i32, String)> = sqlx::query_as(
            r#"
            SELECT gc.connection_id, LOWER(gc.protocol)
            FROM guac_ui_connection_credentials b
            JOIN guacamole_connection gc
              ON gc.connection_id::text = b.connection_id
            WHERE b.credential_id = $1
              AND b.data_source = $2
            "#,
        )
        .bind(&id)
        .bind(conn_ds)
        .fetch_all(&mut *tx)
        .await?;

        if auth_type == "ssh-key" && linked.iter().any(|(_, proto)| proto != "ssh") {
            return Err(ApiError::BadRequest(
                "Cannot switch this shared account to SSH Private Key while it is linked to RDP connection(s)."
                    .into(),
            ));
        }

        for (conn_id, proto) in linked {
            upsert_guac_conn_param(&mut tx, conn_id, "username", &username).await?;
            if auth_type == "password" {
                upsert_guac_conn_param(&mut tx, conn_id, "password", &final_pw).await?;
                delete_guac_conn_params(&mut tx, conn_id, &["private-key", "passphrase"]).await?;
                if proto == "rdp" {
                    if !domain.is_empty() {
                        upsert_guac_conn_param(&mut tx, conn_id, "domain", &domain).await?;
                    } else {
                        delete_guac_conn_params(&mut tx, conn_id, &["domain"]).await?;
                    }
                }
            } else {
                upsert_guac_conn_param(&mut tx, conn_id, "private-key", &final_pk).await?;
                if !final_pp.is_empty() {
                    upsert_guac_conn_param(&mut tx, conn_id, "passphrase", &final_pp).await?;
                } else {
                    delete_guac_conn_params(&mut tx, conn_id, &["passphrase"]).await?;
                }
                delete_guac_conn_params(&mut tx, conn_id, &["password"]).await?;
            }
            synced_count += 1;
        }
    }

    let enc_pw = encrypt_secret(key, &final_pw)?;
    let enc_pk = encrypt_secret(key, &final_pk)?;
    let enc_pp = encrypt_secret(key, &final_pp)?;

    let visibility = payload.normalized_visibility();
    let allowed_users = payload.normalized_allowed_users();
    let allowed_groups = payload.normalized_allowed_groups();

    sqlx::query(
        r#"
        UPDATE guac_ui_credentials
        SET name              = $2,
            description       = $3,
            auth_type         = $4,
            username          = $5,
            domain            = $6,
            secret_password   = $7,
            secret_priv_key   = $8,
            secret_passphrase = $9,
            visibility        = $10,
            allowed_users     = $11,
            allowed_groups    = $12,
            updated_by        = $13,
            updated_at        = NOW()
        WHERE id = $1
        "#,
    )
    .bind(&id)
    .bind(payload.name.trim())
    .bind(payload.description.trim())
    .bind(&auth_type)
    .bind(&username)
    .bind(&domain)
    .bind(&enc_pw)
    .bind(&enc_pk)
    .bind(&enc_pp)
    .bind(&visibility)
    .bind(&allowed_users)
    .bind(&allowed_groups)
    .bind(&user.username)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    let dto = fetch_credential_summary(&state, &id).await?;
    let actor_ip = extract_client_ip(&headers);
    record_audit_event(
        &state,
        "CREDENTIAL_UPDATED",
        &user.username,
        &actor_ip,
        "credential",
        &dto.name,
        "Updated shared login account",
        json!({
            "credentialId": dto.id,
            "authType": dto.auth_type,
            "username": dto.username,
            "domain": dto.domain,
            "syncedConnections": synced_count,
        }),
    )
    .await;

    Ok(Json(dto))
}

/// DELETE /custom-api/credentials/{id}
/// Deletes a shared account and clears its vault-managed secret parameters from linked connections.
pub async fn delete_credential(
    State(state): State<AppState>,
    headers: HeaderMap,
    VaultManageUser(user): VaultManageUser,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    let mut tx = state.db.begin().await?;

    let existing: Option<(String, String, Option<String>)> = sqlx::query_as(
        "SELECT name, visibility, created_by FROM guac_ui_credentials WHERE id = $1 FOR UPDATE",
    )
    .bind(&id)
    .fetch_optional(&mut *tx)
    .await?;

    let Some((cred_name, visibility, created_by)) = existing else {
        return Err(ApiError::NotFound(format!(
            "Shared account '{id}' not found."
        )));
    };

    if !user_can_manage_credential(&user, &visibility, created_by.as_deref()) {
        return Err(ApiError::Forbidden(
            "Only an administrator or the owner can delete this restricted shared account.".into(),
        ));
    }

    let conn_ds = &state.config.connection_data_source;
    let mut unlinked_count = 0usize;
    if has_guacamole_connection_table(&mut tx).await? {
        let linked_ids: Vec<(i32,)> = sqlx::query_as(
            r#"
            SELECT gc.connection_id
            FROM guac_ui_connection_credentials b
            JOIN guacamole_connection gc
              ON gc.connection_id::text = b.connection_id
            WHERE b.credential_id = $1
              AND b.data_source = $2
            "#,
        )
        .bind(&id)
        .bind(conn_ds)
        .fetch_all(&mut *tx)
        .await?;

        for (conn_id,) in linked_ids {
            delete_guac_conn_params(
                &mut tx,
                conn_id,
                &["password", "private-key", "passphrase"],
            )
            .await?;
            unlinked_count += 1;
        }
    }

    sqlx::query("DELETE FROM guac_ui_credentials WHERE id = $1")
        .bind(&id)
        .execute(&mut *tx)
        .await?;

    tx.commit().await?;

    let actor_ip = extract_client_ip(&headers);
    record_audit_event(
        &state,
        "CREDENTIAL_DELETED",
        &user.username,
        &actor_ip,
        "credential",
        &cred_name,
        "Deleted shared login account",
        json!({
            "credentialId": id,
            "unlinkedConnections": unlinked_count,
        }),
    )
    .await;

    tracing::info!(
        user = %user.username,
        credential_id = %id,
        unlinked_connections = unlinked_count,
        "Deleted shared login account"
    );
    Ok(StatusCode::NO_CONTENT)
}

/// Resolve and decrypt a shared account by ID after enforcing per-credential ACL for `caller`.
pub async fn resolve_shared_credential_for_user(
    state: &AppState,
    id: &str,
    caller: &AuthenticatedUser,
) -> Result<ResolvedSharedCredential, ApiError> {
    let row: Option<CredentialSecretRow> = sqlx::query_as(
        r#"
        SELECT id, name, auth_type, username, domain,
               secret_password, secret_priv_key, secret_passphrase,
               visibility, allowed_users, allowed_groups, created_by
        FROM guac_ui_credentials
        WHERE id = $1
        "#,
    )
    .bind(id)
    .fetch_optional(&state.db)
    .await?;

    let row = row.ok_or_else(|| {
        ApiError::BadRequest(format!(
            "Selected shared account '{id}' no longer exists."
        ))
    })?;

    if !user_can_use_credential(
        caller,
        &row.visibility,
        row.created_by.as_deref(),
        &row.allowed_users,
        &row.allowed_groups,
    ) {
        return Err(ApiError::Forbidden(
            "You do not have permission to use this restricted shared account.".into(),
        ));
    }

    Ok(ResolvedSharedCredential {
        id: row.id,
        name: row.name,
        auth_type: row.auth_type,
        username: row.username,
        domain: row.domain,
        password: decrypt_secret_with_config(&state.config, &row.secret_password)?,
        private_key: decrypt_secret_with_config(&state.config, &row.secret_priv_key)?,
        passphrase: decrypt_secret_with_config(&state.config, &row.secret_passphrase)?,
    })
}

/// Inject a resolved Shared Account's credentials into a Guacamole connection `parameters` object.
pub fn apply_shared_credential_to_params(
    cred: &ResolvedSharedCredential,
    protocol: &str,
    params: &mut Map<String, Value>,
) -> Result<(), String> {
    let proto = protocol.trim().to_ascii_lowercase();
    if cred.auth_type == "ssh-key" && proto != "ssh" {
        return Err(format!(
            "Shared account '{}' uses an SSH Private Key and can only be used with SSH connections.",
            cred.name
        ));
    }

    params.insert("username".into(), Value::String(cred.username.clone()));

    if cred.auth_type == "password" {
        params.insert("password".into(), Value::String(cred.password.clone()));
        params.remove("private-key");
        params.remove("passphrase");
        if proto == "rdp" {
            if !cred.domain.is_empty() {
                params.insert("domain".into(), Value::String(cred.domain.clone()));
            } else {
                params.remove("domain");
            }
        }
    } else {
        params.insert(
            "private-key".into(),
            Value::String(cred.private_key.clone()),
        );
        if !cred.passphrase.is_empty() {
            params.insert("passphrase".into(), Value::String(cred.passphrase.clone()));
        } else {
            params.remove("passphrase");
        }
        params.remove("password");
    }

    Ok(())
}

pub async fn upsert_connection_credential_binding(
    state: &AppState,
    data_source: &str,
    connection_id: &str,
    credential_id: &str,
    updated_by: &str,
) {
    if data_source.trim().is_empty()
        || connection_id.trim().is_empty()
        || credential_id.trim().is_empty()
    {
        return;
    }
    if let Err(err) = sqlx::query(
        r#"
        INSERT INTO guac_ui_connection_credentials (
            data_source, connection_id, credential_id, updated_by, updated_at
        )
        VALUES ($1, $2, $3, $4, NOW())
        ON CONFLICT (data_source, connection_id)
        DO UPDATE SET
            credential_id = EXCLUDED.credential_id,
            updated_by    = EXCLUDED.updated_by,
            updated_at    = NOW()
        "#,
    )
    .bind(data_source)
    .bind(connection_id)
    .bind(credential_id)
    .bind(updated_by)
    .execute(&state.db)
    .await
    {
        tracing::error!(
            error = %err,
            data_source = %data_source,
            connection_id = %connection_id,
            credential_id = %credential_id,
            "Failed to persist connection credential binding"
        );
    }
}

pub async fn remove_connection_credential_binding(
    state: &AppState,
    data_source: &str,
    connection_id: &str,
) {
    if data_source.trim().is_empty() || connection_id.trim().is_empty() {
        return;
    }
    let _ = sqlx::query(
        r#"
        DELETE FROM guac_ui_connection_credentials
        WHERE data_source = $1 AND connection_id = $2
        "#,
    )
    .bind(data_source)
    .bind(connection_id)
    .execute(&state.db)
    .await;
}

pub async fn is_connection_bound_to_credential(
    state: &AppState,
    data_source: &str,
    connection_id: &str,
) -> bool {
    sqlx::query_scalar::<_, bool>(
        r#"
        SELECT EXISTS (
            SELECT 1
            FROM guac_ui_connection_credentials
            WHERE data_source = $1
              AND connection_id = $2
        )
        "#,
    )
    .bind(data_source)
    .bind(connection_id)
    .fetch_one(&state.db)
    .await
    .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aes_gcm_vault_roundtrip_and_tamper_detection() {
        use sha2::{Digest, Sha256};

        let key: [u8; 32] = Sha256::digest(Uuid::new_v4().as_bytes()).into();
        let secret = "S3cr3t!Pass-ไทย-🔐";
        let ct1 = encrypt_secret(&key, secret).unwrap();
        let ct2 = encrypt_secret(&key, secret).unwrap();
        assert!(ct1.starts_with(ENC_PREFIX));
        // Random CSPRNG nonces ensure identical secrets produce distinct ciphertexts.
        assert_ne!(ct1, ct2);
        assert_eq!(decrypt_secret(&key, &ct1).unwrap(), secret);
        assert_eq!(decrypt_secret(&key, &ct2).unwrap(), secret);

        // Wrong key must fail authentication tag check.
        let wrong_key: [u8; 32] = Sha256::digest(Uuid::new_v4().as_bytes()).into();
        assert_ne!(key, wrong_key);
        assert!(decrypt_secret(&wrong_key, &ct1).is_err());

        // Empty string stays empty.
        assert_eq!(encrypt_secret(&key, "").unwrap(), "");
        assert_eq!(decrypt_secret(&key, "").unwrap(), "");

        // Rotation fallback decrypts old ciphertext under previous key.
        assert_eq!(
            decrypt_secret_with_fallback(&wrong_key, Some(&key), &ct1).unwrap(),
            secret
        );
        assert!(decrypt_secret_with_fallback(&wrong_key, None, &ct1).is_err());
    }

    #[test]
    fn normalizes_private_key_crlf_and_trailing_newline() {
        let raw = "-----BEGIN OPENSSH PRIVATE KEY-----\r\nabc123\r\n-----END OPENSSH PRIVATE KEY-----";
        let norm = normalize_private_key(raw);
        assert_eq!(
            norm,
            "-----BEGIN OPENSSH PRIVATE KEY-----\nabc123\n-----END OPENSSH PRIVATE KEY-----\n"
        );
        assert_eq!(normalize_private_key("   "), "");
    }

    #[test]
    fn applies_shared_credentials_and_enforces_protocol_compatibility() {
        let ssh_key_cred = ResolvedSharedCredential {
            id: "cred-1".into(),
            name: "Prod Linux Key".into(),
            auth_type: "ssh-key".into(),
            username: "ubuntu".into(),
            domain: "".into(),
            password: "".into(),
            private_key: "-----BEGIN OPENSSH PRIVATE KEY-----\nkey\n".into(),
            passphrase: "key-pass".into(),
        };

        // Incompatible with RDP
        let mut rdp_params = Map::new();
        assert!(apply_shared_credential_to_params(&ssh_key_cred, "rdp", &mut rdp_params).is_err());

        // Compatible with SSH (replaces stale password)
        let mut ssh_params = Map::new();
        ssh_params.insert("password".into(), Value::String("old-pass".into()));
        apply_shared_credential_to_params(&ssh_key_cred, "ssh", &mut ssh_params).unwrap();
        assert_eq!(ssh_params["username"], "ubuntu");
        assert_eq!(
            ssh_params["private-key"],
            "-----BEGIN OPENSSH PRIVATE KEY-----\nkey\n"
        );
        assert_eq!(ssh_params["passphrase"], "key-pass");
        assert!(!ssh_params.contains_key("password"));

        // Password + Domain account on RDP
        let ad_cred = ResolvedSharedCredential {
            id: "cred-2".into(),
            name: "CORP Domain Admin".into(),
            auth_type: "password".into(),
            username: "svc-bastion".into(),
            domain: "CORP".into(),
            password: "WinPassword!".into(),
            private_key: "".into(),
            passphrase: "".into(),
        };
        apply_shared_credential_to_params(&ad_cred, "rdp", &mut rdp_params).unwrap();
        assert_eq!(rdp_params["username"], "svc-bastion");
        assert_eq!(rdp_params["password"], "WinPassword!");
        assert_eq!(rdp_params["domain"], "CORP");
    }

    #[test]
    fn enforces_per_credential_acl_for_use_and_manage() {
        let admin = AuthenticatedUser {
            username: "guacadmin".into(),
            data_source: "postgresql".into(),
            is_admin: true,
            is_auditor: true,
            is_soc_operator: true,
            can_manage_templates: true,
            is_anonymous: false,
            groups: vec![],
            roles: vec![],
            permissions: vec![],
        };
        let owner = AuthenticatedUser {
            username: "alice".into(),
            data_source: "postgresql".into(),
            is_admin: false,
            is_auditor: false,
            is_soc_operator: false,
            can_manage_templates: true,
            is_anonymous: false,
            groups: vec!["infra-ops".into()],
            roles: vec![],
            permissions: vec![],
        };
        let allowed_by_group = AuthenticatedUser {
            username: "bob".into(),
            data_source: "postgresql".into(),
            is_admin: false,
            is_auditor: false,
            is_soc_operator: false,
            can_manage_templates: true,
            is_anonymous: false,
            groups: vec!["dba-team".into()],
            roles: vec![],
            permissions: vec![],
        };
        let outsider = AuthenticatedUser {
            username: "eve".into(),
            data_source: "postgresql".into(),
            is_admin: false,
            is_auditor: false,
            is_soc_operator: false,
            can_manage_templates: true,
            is_anonymous: false,
            groups: vec!["dev".into()],
            roles: vec![],
            permissions: vec![],
        };

        let users = vec!["carol".to_string()];
        let groups = vec!["DBA-TEAM".to_string()];

        assert!(user_can_use_credential(&admin, "restricted", Some("alice"), &users, &groups));
        assert!(user_can_use_credential(&owner, "restricted", Some("alice"), &users, &groups));
        assert!(user_can_use_credential(
            &allowed_by_group,
            "restricted",
            Some("alice"),
            &users,
            &groups
        ));
        assert!(!user_can_use_credential(
            &outsider,
            "restricted",
            Some("alice"),
            &users,
            &groups
        ));

        // Only admin or creator can modify/delete a restricted credential
        assert!(user_can_manage_credential(&admin, "restricted", Some("alice")));
        assert!(user_can_manage_credential(&owner, "restricted", Some("alice")));
        assert!(!user_can_manage_credential(
            &allowed_by_group,
            "restricted",
            Some("alice")
        ));
        assert!(!user_can_manage_credential(&outsider, "restricted", Some("alice")));

        // Unrestricted ('all') remains usable & manageable by any template editor
        assert!(user_can_use_credential(&outsider, "all", Some("alice"), &[], &[]));
        assert!(user_can_manage_credential(&outsider, "all", Some("alice")));
    }
}
