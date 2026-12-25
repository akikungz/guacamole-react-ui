use axum::{
    Json,
    extract::{Path, Query, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use chrono::{DateTime, Duration as ChronoDuration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{FromRow, Postgres, Transaction};
use uuid::Uuid;

use crate::{
    auth::{IdentityManageUser, extract_client_ip, hash_token},
    cluster::{broadcast_policy_invalidate, terminate_all_user_sessions},
    error::{ApiError, ApiResult},
    routes::{
        audit::record_audit_event,
        identity::{upsert_guac_group, upsert_guac_membership},
        sso::random_token_b64,
    },
    state::AppState,
};

const SCIM_CONTENT_TYPE: &str = "application/scim+json; charset=utf-8";
const SCIM_SCHEMA_USER: &str = "urn:ietf:params:scim:schemas:core:2.0:User";
const SCIM_SCHEMA_GROUP: &str = "urn:ietf:params:scim:schemas:core:2.0:Group";
const SCIM_SCHEMA_LIST: &str = "urn:ietf:params:scim:api:messages:2.0:ListResponse";
const SCIM_SCHEMA_ERROR: &str = "urn:ietf:params:scim:api:messages:2.0:Error";
const SCIM_SCHEMA_PATCH: &str = "urn:ietf:params:scim:api:messages:2.0:PatchOp";

// ---- Admin Token Management DTOs & Routes -----------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScimTokenDto {
    pub id: String,
    pub name: String,
    pub description: String,
    pub token_prefix: String,
    pub enabled: bool,
    pub last_used_at: Option<DateTime<Utc>>,
    pub last_used_ip: String,
    pub request_count: i64,
    pub created_by: Option<String>,
    pub created_at: DateTime<Utc>,
    pub expires_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatedScimTokenResponse {
    pub token: ScimTokenDto,
    pub secret_token: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateScimTokenRequest {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub expires_in_days: Option<i64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateScimTokenRequest {
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub enabled: bool,
}

#[derive(FromRow)]
struct ScimTokenRow {
    id: String,
    name: String,
    description: String,
    token_prefix: String,
    enabled: bool,
    last_used_at: Option<DateTime<Utc>>,
    last_used_ip: String,
    request_count: i64,
    created_by: Option<String>,
    created_at: DateTime<Utc>,
    expires_at: Option<DateTime<Utc>>,
}

impl From<ScimTokenRow> for ScimTokenDto {
    fn from(r: ScimTokenRow) -> Self {
        Self {
            id: r.id,
            name: r.name,
            description: r.description,
            token_prefix: r.token_prefix,
            enabled: r.enabled,
            last_used_at: r.last_used_at,
            last_used_ip: r.last_used_ip,
            request_count: r.request_count,
            created_by: r.created_by,
            created_at: r.created_at,
            expires_at: r.expires_at,
        }
    }
}

/// GET /custom-api/scim/tokens (admin only)
pub async fn list_scim_tokens(
    State(state): State<AppState>,
    IdentityManageUser(_user): IdentityManageUser,
) -> ApiResult<Json<Vec<ScimTokenDto>>> {
    let rows: Vec<ScimTokenRow> = sqlx::query_as(
        r#"
        SELECT id, name, description, token_prefix, enabled,
               last_used_at, last_used_ip, request_count,
               created_by, created_at, expires_at
        FROM guac_ui_scim_tokens
        ORDER BY created_at DESC
        "#,
    )
    .fetch_all(&state.db)
    .await?;
    Ok(Json(rows.into_iter().map(Into::into).collect()))
}

/// POST /custom-api/scim/tokens (admin only — returns raw bearer token once)
pub async fn create_scim_token(
    State(state): State<AppState>,
    headers: HeaderMap,
    IdentityManageUser(user): IdentityManageUser,
    Json(payload): Json<CreateScimTokenRequest>,
) -> ApiResult<(StatusCode, Json<CreatedScimTokenResponse>)> {
    let name = payload.name.trim();
    if name.is_empty() || name.len() > 120 {
        return Err(ApiError::BadRequest(
            "SCIM token name must be between 1 and 120 characters.".into(),
        ));
    }
    if payload.description.len() > 500 {
        return Err(ApiError::BadRequest(
            "SCIM token description must be 500 characters or fewer.".into(),
        ));
    }
    let expires_at = match payload.expires_in_days {
        Some(days) if days > 0 => {
            if days > 3650 {
                return Err(ApiError::BadRequest(
                    "expiresInDays must be between 1 and 3650.".into(),
                ));
            }
            Some(Utc::now() + ChronoDuration::days(days))
        }
        _ => None,
    };

    let id = format!("scim-{}", Uuid::new_v4().simple());
    let raw_token = format!("scim_{}", random_token_b64());
    let prefix: String = raw_token.chars().take(12).collect();
    let token_hash = hash_token(&raw_token);

    let row: ScimTokenRow = sqlx::query_as(
        r#"
        INSERT INTO guac_ui_scim_tokens (
            id, name, description, token_prefix, token_hash, enabled,
            created_by, created_at, expires_at
        )
        VALUES ($1, $2, $3, $4, $5, TRUE, $6, NOW(), $7)
        RETURNING id, name, description, token_prefix, enabled,
                  last_used_at, last_used_ip, request_count,
                  created_by, created_at, expires_at
        "#,
    )
    .bind(&id)
    .bind(name)
    .bind(payload.description.trim())
    .bind(&prefix)
    .bind(&token_hash)
    .bind(&user.username)
    .bind(expires_at)
    .fetch_one(&state.db)
    .await?;

    record_audit_event(
        &state,
        "SCIM_TOKEN_CREATED",
        &user.username,
        &extract_client_ip(&headers),
        "scim_token",
        &row.name,
        "Created SCIM 2.0 bearer token",
        json!({ "id": row.id, "prefix": row.token_prefix, "expiresAt": row.expires_at }),
    )
    .await;

    Ok((
        StatusCode::CREATED,
        Json(CreatedScimTokenResponse {
            token: row.into(),
            secret_token: raw_token,
        }),
    ))
}

/// PUT /custom-api/scim/tokens/{id} (admin only)
pub async fn update_scim_token(
    State(state): State<AppState>,
    headers: HeaderMap,
    IdentityManageUser(user): IdentityManageUser,
    Path(id): Path<String>,
    Json(payload): Json<UpdateScimTokenRequest>,
) -> ApiResult<Json<ScimTokenDto>> {
    let name = payload.name.trim();
    if name.is_empty() || name.len() > 120 {
        return Err(ApiError::BadRequest(
            "SCIM token name must be between 1 and 120 characters.".into(),
        ));
    }
    let row: Option<ScimTokenRow> = sqlx::query_as(
        r#"
        UPDATE guac_ui_scim_tokens
        SET name = $2,
            description = $3,
            enabled = $4
        WHERE id = $1
        RETURNING id, name, description, token_prefix, enabled,
                  last_used_at, last_used_ip, request_count,
                  created_by, created_at, expires_at
        "#,
    )
    .bind(&id)
    .bind(name)
    .bind(payload.description.trim())
    .bind(payload.enabled)
    .fetch_optional(&state.db)
    .await?;

    let row = row.ok_or_else(|| ApiError::NotFound(format!("SCIM token '{id}' not found.")))?;

    record_audit_event(
        &state,
        "SCIM_TOKEN_UPDATED",
        &user.username,
        &extract_client_ip(&headers),
        "scim_token",
        &row.name,
        "Updated SCIM 2.0 bearer token",
        json!({ "id": row.id, "enabled": row.enabled }),
    )
    .await;

    Ok(Json(row.into()))
}

/// DELETE /custom-api/scim/tokens/{id} (admin only)
pub async fn delete_scim_token(
    State(state): State<AppState>,
    headers: HeaderMap,
    IdentityManageUser(user): IdentityManageUser,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    let deleted: Option<(String,)> =
        sqlx::query_as("DELETE FROM guac_ui_scim_tokens WHERE id = $1 RETURNING name")
            .bind(&id)
            .fetch_optional(&state.db)
            .await?;
    let (name,) =
        deleted.ok_or_else(|| ApiError::NotFound(format!("SCIM token '{id}' not found.")))?;

    record_audit_event(
        &state,
        "SCIM_TOKEN_DELETED",
        &user.username,
        &extract_client_ip(&headers),
        "scim_token",
        &name,
        "Revoked SCIM 2.0 bearer token",
        json!({ "id": id }),
    )
    .await;

    Ok(StatusCode::NO_CONTENT)
}

// ---- SCIM 2.0 Helpers & Auth (RFC 7643 / RFC 7644) -------------------------

fn scim_json_response(status: StatusCode, value: Value) -> Response {
    (
        status,
        [(header::CONTENT_TYPE, SCIM_CONTENT_TYPE)],
        value.to_string(),
    )
        .into_response()
}

fn scim_error(status: StatusCode, detail: impl Into<String>) -> Response {
    scim_json_response(
        status,
        json!({
            "schemas": [SCIM_SCHEMA_ERROR],
            "status": status.as_u16().to_string(),
            "detail": detail.into(),
        }),
    )
}

fn scim_rate_limited(retry_after_secs: u64) -> Response {
    let mut resp = scim_error(
        StatusCode::TOO_MANY_REQUESTS,
        format!("Too many SCIM requests. Retry after {retry_after_secs} seconds."),
    );
    if let Ok(val) = axum::http::HeaderValue::from_str(&retry_after_secs.max(1).to_string()) {
        resp.headers_mut().insert(header::RETRY_AFTER, val);
    }
    resp
}

async fn authenticate_scim_bearer(
    state: &AppState,
    headers: &HeaderMap,
) -> Result<(String, String), Response> {
    let actor_ip = extract_client_ip(headers);
    let rate_ip = if actor_ip.is_empty() {
        "unknown"
    } else {
        actor_ip.as_str()
    };

    if let Err(retry_after) = state.rate_limiter.check_rate(
        &format!("scim:{rate_ip}"),
        state.config.scim_rate_limit_per_min,
        std::time::Duration::from_secs(60),
    ) {
        let audit_key = format!("scim_rate:{rate_ip}");
        if state.rate_limiter.should_audit_rate_limit(&audit_key) {
            record_audit_event(
                state,
                "SCIM_RATE_LIMITED",
                "scim",
                &actor_ip,
                "scim",
                rate_ip,
                "Rate-limited SCIM 2.0 endpoint requests",
                json!({ "retryAfterSeconds": retry_after }),
            )
            .await;
        }
        return Err(scim_rate_limited(retry_after));
    }
    if let Err(retry_after) = state.rate_limiter.check_scim_failure_lockout(rate_ip) {
        let audit_key = format!("scim_lock:{rate_ip}");
        if state.rate_limiter.should_audit_rate_limit(&audit_key) {
            record_audit_event(
                state,
                "SCIM_RATE_LIMITED",
                "scim",
                &actor_ip,
                "scim",
                rate_ip,
                "Locked out SCIM 2.0 client after repeated invalid bearer tokens",
                json!({ "retryAfterSeconds": retry_after }),
            )
            .await;
        }
        return Err(scim_rate_limited(retry_after));
    }

    let auth_header = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .unwrap_or("");
    let raw_token = auth_header
        .strip_prefix("Bearer ")
        .or_else(|| auth_header.strip_prefix("bearer "))
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let Some(raw_token) = raw_token else {
        state.rate_limiter.record_scim_auth_failure(rate_ip);
        return Err(scim_error(
            StatusCode::UNAUTHORIZED,
            "Missing or invalid Bearer token.",
        ));
    };

    let token_hash = hash_token(raw_token);
    let updated: Option<(String, String)> = sqlx::query_as(
        r#"
        UPDATE guac_ui_scim_tokens
        SET last_used_at = NOW(),
            last_used_ip = $2,
            request_count = request_count + 1
        WHERE token_hash = $1
          AND enabled = TRUE
          AND (expires_at IS NULL OR expires_at > NOW())
        RETURNING id, name
        "#,
    )
    .bind(&token_hash)
    .bind(&actor_ip)
    .fetch_optional(&state.db)
    .await
    .map_err(|_| scim_error(StatusCode::INTERNAL_SERVER_ERROR, "Database error"))?;

    match updated {
        Some((_id, name)) => {
            state.rate_limiter.clear_scim_auth_failures(rate_ip);
            state.metrics.inc_scim_request();
            Ok((format!("scim:{name}"), actor_ip))
        }
        None => {
            state.rate_limiter.record_scim_auth_failure(rate_ip);
            Err(scim_error(
                StatusCode::UNAUTHORIZED,
                "SCIM bearer token is invalid, disabled, or expired.",
            ))
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScimListQuery {
    pub filter: Option<String>,
    pub start_index: Option<i64>,
    pub count: Option<i64>,
}

/// Parse simple SCIM equality filters (`attr eq "value"`).
pub fn parse_scim_filter(raw: &str) -> Option<(String, String)> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    let idx = lower.find(" eq ")?;
    let attr = trimmed[..idx].trim().to_ascii_lowercase();
    let rest = trimmed[idx + 4..].trim();
    let value = if let Some(inner) = rest.strip_prefix('"').and_then(|s| s.strip_suffix('"')) {
        inner.replace("\\\"", "\"")
    } else if let Some(inner) = rest.strip_prefix('\'').and_then(|s| s.strip_suffix('\'')) {
        inner.to_string()
    } else {
        rest.to_string()
    };
    if attr.is_empty() || value.is_empty() {
        return None;
    }
    Some((attr, value))
}

/// Parse SCIM boolean values including Entra ID's `"True"` / `"False"` string quirk.
pub fn parse_scim_bool(v: &Value) -> Option<bool> {
    if let Some(b) = v.as_bool() {
        return Some(b);
    }
    if let Some(s) = v.as_str() {
        return match s.trim().to_ascii_lowercase().as_str() {
            "true" | "1" => Some(true),
            "false" | "0" => Some(false),
            _ => None,
        };
    }
    None
}

/// Extract member ID from Entra ID / Okta SCIM path filter `members[value eq "12"]`.
pub fn extract_member_filter_id(path: &str) -> Option<String> {
    let lower = path.to_ascii_lowercase();
    let start = lower.find("members[")?;
    let rest = &path[start + 8..];
    let end = rest.find(']')?;
    let inner = rest[..end].trim();
    let (attr, val) = parse_scim_filter(inner)?;
    if attr == "value" { Some(val) } else { None }
}

fn extract_email_from_scim(body: &Value) -> Option<String> {
    let arr = body.get("emails")?.as_array()?;
    let primary = arr.iter().find(|e| e.get("primary").and_then(parse_scim_bool) == Some(true));
    primary
        .or_else(|| arr.first())
        .and_then(|e| e.get("value"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn extract_display_name_from_scim(body: &Value) -> Option<String> {
    if let Some(d) = body
        .get("displayName")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return Some(d.to_string());
    }
    let name_obj = body.get("name")?.as_object()?;
    if let Some(f) = name_obj
        .get("formatted")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return Some(f.to_string());
    }
    let given = name_obj.get("givenName").and_then(Value::as_str).unwrap_or("").trim();
    let family = name_obj.get("familyName").and_then(Value::as_str).unwrap_or("").trim();
    let combined = format!("{given} {family}").trim().to_string();
    if combined.is_empty() { None } else { Some(combined) }
}

fn build_scim_user_json(
    entity_id: i32,
    username: &str,
    external_id: &str,
    full_name: Option<&str>,
    email: Option<&str>,
    disabled: bool,
) -> Value {
    let id_str = entity_id.to_string();
    let display = full_name.unwrap_or(username);
    let mut obj = json!({
        "schemas": [SCIM_SCHEMA_USER],
        "id": id_str,
        "userName": username,
        "displayName": display,
        "name": {
            "formatted": display,
        },
        "active": !disabled,
        "meta": {
            "resourceType": "User",
            "location": format!("/custom-api/scim/v2/Users/{id_str}"),
        }
    });
    if !external_id.is_empty() {
        obj["externalId"] = Value::String(external_id.to_string());
    }
    if let Some(em) = email.filter(|s| !s.trim().is_empty()) {
        obj["emails"] = json!([{ "value": em, "primary": true, "type": "work" }]);
    } else {
        obj["emails"] = json!([]);
    }
    obj
}

fn build_scim_group_json(
    entity_id: i32,
    display_name: &str,
    external_id: &str,
    members: Vec<(i32, String)>,
) -> Value {
    let id_str = entity_id.to_string();
    let members_json: Vec<Value> = members
        .into_iter()
        .map(|(mid, mname)| {
            json!({
                "value": mid.to_string(),
                "display": mname,
            })
        })
        .collect();
    let mut obj = json!({
        "schemas": [SCIM_SCHEMA_GROUP],
        "id": id_str,
        "displayName": display_name,
        "members": members_json,
        "meta": {
            "resourceType": "Group",
            "location": format!("/custom-api/scim/v2/Groups/{id_str}"),
        }
    });
    if !external_id.is_empty() {
        obj["externalId"] = Value::String(external_id.to_string());
    }
    obj
}

fn make_random_password_pair() -> (Vec<u8>, Vec<u8>) {
    let salt_uuid = Uuid::new_v4();
    let pw_uuid = Uuid::new_v4();
    let mut salt = Vec::with_capacity(32);
    salt.extend_from_slice(salt_uuid.as_bytes());
    salt.extend_from_slice(pw_uuid.as_bytes());
    let mut hasher = Sha256::new();
    hasher.update(Uuid::new_v4().as_bytes());
    hasher.update(&salt);
    (hasher.finalize().to_vec(), salt)
}

// ---- SCIM 2.0 Discovery Endpoints -------------------------------------------

pub async fn service_provider_config(State(state): State<AppState>, headers: HeaderMap) -> Response {
    if let Err(resp) = authenticate_scim_bearer(&state, &headers).await {
        return resp;
    }
    scim_json_response(
        StatusCode::OK,
        json!({
            "schemas": ["urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig"],
            "patch": { "supported": true },
            "bulk": { "supported": false, "maxOperations": 0, "maxPayloadSize": 0 },
            "filter": { "supported": true, "maxResults": 500 },
            "changePassword": { "supported": false },
            "sort": { "supported": false },
            "etag": { "supported": false },
            "authenticationSchemes": [
                {
                    "type": "oauthbearertoken",
                    "name": "OAuth Bearer Token",
                    "description": "SCIM 2.0 Bearer token managed from Bastion Admin UI",
                    "primary": true
                }
            ]
        }),
    )
}

pub async fn resource_types(State(state): State<AppState>, headers: HeaderMap) -> Response {
    if let Err(resp) = authenticate_scim_bearer(&state, &headers).await {
        return resp;
    }
    scim_json_response(
        StatusCode::OK,
        json!({
            "schemas": [SCIM_SCHEMA_LIST],
            "totalResults": 2,
            "Resources": [
                {
                    "schemas": ["urn:ietf:params:scim:schemas:core:2.0:ResourceType"],
                    "id": "User",
                    "name": "User",
                    "endpoint": "/Users",
                    "schema": SCIM_SCHEMA_USER
                },
                {
                    "schemas": ["urn:ietf:params:scim:schemas:core:2.0:ResourceType"],
                    "id": "Group",
                    "name": "Group",
                    "endpoint": "/Groups",
                    "schema": SCIM_SCHEMA_GROUP
                }
            ]
        }),
    )
}

pub async fn schemas(State(state): State<AppState>, headers: HeaderMap) -> Response {
    if let Err(resp) = authenticate_scim_bearer(&state, &headers).await {
        return resp;
    }
    scim_json_response(
        StatusCode::OK,
        json!({
            "schemas": [SCIM_SCHEMA_LIST],
            "totalResults": 2,
            "Resources": [
                {
                    "id": SCIM_SCHEMA_USER,
                    "name": "User",
                    "description": "User Account",
                    "attributes": [
                        { "name": "userName", "type": "string", "required": true, "uniqueness": "server" },
                        { "name": "displayName", "type": "string", "required": false },
                        { "name": "active", "type": "boolean", "required": false },
                        { "name": "emails", "type": "complex", "multiValued": true, "required": false }
                    ]
                },
                {
                    "id": SCIM_SCHEMA_GROUP,
                    "name": "Group",
                    "description": "Group",
                    "attributes": [
                        { "name": "displayName", "type": "string", "required": true, "uniqueness": "server" },
                        { "name": "members", "type": "complex", "multiValued": true, "required": false }
                    ]
                }
            ]
        }),
    )
}

// ---- SCIM 2.0 Users ---------------------------------------------------------

#[derive(FromRow)]
struct ScimUserRow {
    entity_id: i32,
    name: String,
    external_id: String,
    full_name: Option<String>,
    email_address: Option<String>,
    disabled: bool,
}

async fn fetch_scim_user_by_id(state: &AppState, entity_id: i32) -> Result<Option<ScimUserRow>, sqlx::Error> {
    sqlx::query_as(
        r#"
        SELECT e.entity_id,
               e.name,
               COALESCE(m.external_id, '') AS external_id,
               u.full_name,
               u.email_address,
               u.disabled
        FROM guacamole_entity e
        JOIN guacamole_user u ON u.entity_id = e.entity_id
        LEFT JOIN guac_ui_scim_mappings m ON m.entity_id = e.entity_id AND m.resource_type = 'User'
        WHERE e.type = 'USER' AND e.entity_id = $1
        "#,
    )
    .bind(entity_id)
    .fetch_optional(&state.db)
    .await
}

pub async fn list_users(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<ScimListQuery>,
) -> Response {
    if let Err(resp) = authenticate_scim_bearer(&state, &headers).await {
        return resp;
    }
    let start_index = query.start_index.unwrap_or(1).max(1);
    let count = query.count.unwrap_or(100).clamp(0, 500);
    let offset = start_index - 1;
    let parsed_filter = query.filter.as_deref().and_then(parse_scim_filter);

    let (filter_attr, filter_val) = match parsed_filter {
        Some((a, v)) => (Some(a), Some(v)),
        None => (None, None),
    };

    let rows: Result<Vec<ScimUserRow>, sqlx::Error> = sqlx::query_as(
        r#"
        SELECT e.entity_id,
               e.name,
               COALESCE(m.external_id, '') AS external_id,
               u.full_name,
               u.email_address,
               u.disabled
        FROM guacamole_entity e
        JOIN guacamole_user u ON u.entity_id = e.entity_id
        LEFT JOIN guac_ui_scim_mappings m ON m.entity_id = e.entity_id AND m.resource_type = 'User'
        WHERE e.type = 'USER'
          AND (
              $1::text IS NULL
              OR ($1 = 'username' AND LOWER(e.name) = LOWER($2))
              OR ($1 = 'externalid' AND COALESCE(m.external_id, '') = $2)
              OR ($1 = 'emails.value' AND LOWER(COALESCE(u.email_address, '')) = LOWER($2))
          )
        ORDER BY e.entity_id ASC
        "#,
    )
    .bind(&filter_attr)
    .bind(&filter_val)
    .fetch_all(&state.db)
    .await;

    let rows = match rows {
        Ok(r) => r,
        Err(_) => return scim_error(StatusCode::INTERNAL_SERVER_ERROR, "Failed to query users."),
    };
    let total = rows.len();
    let page: Vec<Value> = rows
        .into_iter()
        .skip(offset as usize)
        .take(count as usize)
        .map(|r| {
            build_scim_user_json(
                r.entity_id,
                &r.name,
                &r.external_id,
                r.full_name.as_deref(),
                r.email_address.as_deref(),
                r.disabled,
            )
        })
        .collect();
    let items_per_page = page.len();

    scim_json_response(
        StatusCode::OK,
        json!({
            "schemas": [SCIM_SCHEMA_LIST],
            "totalResults": total,
            "startIndex": start_index,
            "itemsPerPage": items_per_page,
            "Resources": page,
        }),
    )
}

pub async fn get_user(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Response {
    if let Err(resp) = authenticate_scim_bearer(&state, &headers).await {
        return resp;
    }
    let Ok(entity_id) = id.parse::<i32>() else {
        return scim_error(StatusCode::NOT_FOUND, "User not found.");
    };
    match fetch_scim_user_by_id(&state, entity_id).await {
        Ok(Some(r)) => scim_json_response(
            StatusCode::OK,
            build_scim_user_json(
                r.entity_id,
                &r.name,
                &r.external_id,
                r.full_name.as_deref(),
                r.email_address.as_deref(),
                r.disabled,
            ),
        ),
        Ok(None) => scim_error(StatusCode::NOT_FOUND, "User not found."),
        Err(_) => scim_error(StatusCode::INTERNAL_SERVER_ERROR, "Database error."),
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScimUserPayload {
    #[serde(default)]
    pub user_name: Option<String>,
    #[serde(default)]
    pub external_id: Option<String>,
    #[serde(default)]
    pub display_name: Option<String>,
    #[serde(default)]
    pub name: Option<Value>,
    #[serde(default)]
    pub emails: Option<Value>,
    #[serde(default)]
    pub active: Option<Value>,
}

impl ScimUserPayload {
    fn display_name_value(&self) -> Option<String> {
        extract_display_name_from_scim(&json!({
            "displayName": self.display_name,
            "name": self.name,
        }))
    }

    fn email_value(&self) -> Option<String> {
        extract_email_from_scim(&json!({
            "emails": self.emails,
        }))
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScimGroupPayload {
    #[serde(default)]
    pub display_name: Option<String>,
    #[serde(default)]
    pub external_id: Option<String>,
    #[serde(default)]
    pub members: Option<Value>,
}

#[derive(Debug, Deserialize)]
pub struct ScimPatchOperation {
    #[serde(default)]
    pub op: Option<String>,
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub value: Option<Value>,
}

#[derive(Debug, Deserialize)]
pub struct ScimPatchPayload {
    #[serde(rename = "Operations", alias = "operations", default)]
    pub operations: Vec<ScimPatchOperation>,
}

pub async fn create_user(
    State(state): State<AppState>,
    headers: HeaderMap,
    payload: Result<Json<ScimUserPayload>, JsonRejection>,
) -> Response {
    let (actor, actor_ip) = match authenticate_scim_bearer(&state, &headers).await {
        Ok(ok) => ok,
        Err(resp) => return resp,
    };
    let Ok(Json(payload)) = payload else {
        return scim_error(StatusCode::BAD_REQUEST, "Malformed SCIM JSON payload.");
    };
    let username = payload
        .user_name
        .as_deref()
        .map(str::trim)
        .unwrap_or("");
    if username.is_empty() || username.len() > 128 {
        return scim_error(StatusCode::BAD_REQUEST, "userName is required (1..128 chars).");
    }
    let external_id = payload
        .external_id
        .as_deref()
        .map(str::trim)
        .unwrap_or("");
    let full_name = payload.display_name_value();
    let email = payload.email_value();
    let active = payload
        .active
        .as_ref()
        .and_then(parse_scim_bool)
        .unwrap_or(true);
    let disabled = !active;

    let mut tx: Transaction<'_, Postgres> = match state.db.begin().await {
        Ok(t) => t,
        Err(_) => return scim_error(StatusCode::INTERNAL_SERVER_ERROR, "Database error."),
    };

    let exists: Option<(i32,)> = sqlx::query_as(
        "SELECT entity_id FROM guacamole_entity WHERE type = 'USER' AND LOWER(name) = LOWER($1)",
    )
    .bind(username)
    .fetch_optional(&mut *tx)
    .await
    .unwrap_or(None);
    if exists.is_some() {
        return scim_error(
            StatusCode::CONFLICT,
            format!("User '{username}' already exists."),
        );
    }

    let entity_id: i32 = match sqlx::query_scalar(
        "INSERT INTO guacamole_entity (name, type) VALUES ($1, 'USER') RETURNING entity_id",
    )
    .bind(username)
    .fetch_one(&mut *tx)
    .await
    {
        Ok(id) => id,
        Err(_) => return scim_error(StatusCode::INTERNAL_SERVER_ERROR, "Failed to create user entity."),
    };

    let (pw_hash, pw_salt) = make_random_password_pair();
    if sqlx::query(
        r#"
        INSERT INTO guacamole_user (
            entity_id, password_hash, password_salt, password_date,
            disabled, full_name, email_address
        )
        VALUES ($1, $2, $3, NOW(), $4, NULLIF($5, ''), NULLIF($6, ''))
        "#,
    )
    .bind(entity_id)
    .bind(&pw_hash)
    .bind(&pw_salt)
    .bind(disabled)
    .bind(full_name.as_deref().unwrap_or(""))
    .bind(email.as_deref().unwrap_or(""))
    .execute(&mut *tx)
    .await
    .is_err()
    {
        return scim_error(StatusCode::INTERNAL_SERVER_ERROR, "Failed to create user profile.");
    }

    let _ = sqlx::query(
        r#"
        INSERT INTO guac_ui_scim_mappings (entity_id, resource_type, external_id, updated_at)
        VALUES ($1, 'User', $2, NOW())
        ON CONFLICT (entity_id) DO UPDATE SET external_id = EXCLUDED.external_id, updated_at = NOW()
        "#,
    )
    .bind(entity_id)
    .bind(external_id)
    .execute(&mut *tx)
    .await;

    if tx.commit().await.is_err() {
        return scim_error(StatusCode::INTERNAL_SERVER_ERROR, "Database commit failed.");
    }

    record_audit_event(
        &state,
        "SCIM_USER_PROVISIONED",
        &actor,
        &actor_ip,
        "user",
        username,
        "Provisioned user via SCIM 2.0",
        json!({ "entityId": entity_id, "externalId": external_id, "active": active }),
    )
    .await;

    scim_json_response(
        StatusCode::CREATED,
        build_scim_user_json(
            entity_id,
            username,
            external_id,
            full_name.as_deref(),
            email.as_deref(),
            disabled,
        ),
    )
}

pub async fn replace_user(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    payload: Result<Json<ScimUserPayload>, JsonRejection>,
) -> Response {
    let (actor, actor_ip) = match authenticate_scim_bearer(&state, &headers).await {
        Ok(ok) => ok,
        Err(resp) => return resp,
    };
    let Ok(entity_id) = id.parse::<i32>() else {
        return scim_error(StatusCode::NOT_FOUND, "User not found.");
    };
    let Ok(Json(payload)) = payload else {
        return scim_error(StatusCode::BAD_REQUEST, "Malformed SCIM JSON payload.");
    };
    let Some(existing) = fetch_scim_user_by_id(&state, entity_id).await.ok().flatten() else {
        return scim_error(StatusCode::NOT_FOUND, "User not found.");
    };

    let next_username = payload
        .user_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 128)
        .unwrap_or(&existing.name)
        .to_string();
    let next_ext = payload
        .external_id
        .as_deref()
        .map(str::trim)
        .unwrap_or(&existing.external_id)
        .to_string();
    let next_full_name = payload.display_name_value().or(existing.full_name.clone());
    let next_email = payload.email_value().or(existing.email_address.clone());
    let next_active = payload
        .active
        .as_ref()
        .and_then(parse_scim_bool)
        .unwrap_or(!existing.disabled);
    let next_disabled = !next_active;

    if apply_scim_user_update(
        &state,
        entity_id,
        &next_username,
        &next_ext,
        next_full_name.as_deref(),
        next_email.as_deref(),
        next_disabled,
        existing.disabled != next_disabled,
        &actor,
        &actor_ip,
    )
    .await
    .is_err()
    {
        return scim_error(StatusCode::INTERNAL_SERVER_ERROR, "Failed to update user.");
    }

    scim_json_response(
        StatusCode::OK,
        build_scim_user_json(
            entity_id,
            &next_username,
            &next_ext,
            next_full_name.as_deref(),
            next_email.as_deref(),
            next_disabled,
        ),
    )
}

pub async fn patch_user(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    payload: Result<Json<ScimPatchPayload>, JsonRejection>,
) -> Response {
    let (actor, actor_ip) = match authenticate_scim_bearer(&state, &headers).await {
        Ok(ok) => ok,
        Err(resp) => return resp,
    };
    let Ok(entity_id) = id.parse::<i32>() else {
        return scim_error(StatusCode::NOT_FOUND, "User not found.");
    };
    let Ok(Json(payload)) = payload else {
        return scim_error(StatusCode::BAD_REQUEST, "Malformed SCIM PatchOp payload.");
    };
    if payload.operations.len() > 200 {
        return scim_error(StatusCode::BAD_REQUEST, "Too many SCIM PatchOp operations (max 200).");
    }
    let Some(existing) = fetch_scim_user_by_id(&state, entity_id).await.ok().flatten() else {
        return scim_error(StatusCode::NOT_FOUND, "User not found.");
    };
    let _ = SCIM_SCHEMA_PATCH;

    let mut username = existing.name.clone();
    let mut external_id = existing.external_id.clone();
    let mut full_name = existing.full_name.clone();
    let mut email = existing.email_address.clone();
    let mut disabled = existing.disabled;

    for op in &payload.operations {
        let op_name = op.op.as_deref().unwrap_or("").to_ascii_lowercase();
        let path = op.path.as_deref().unwrap_or("").trim().to_ascii_lowercase();
        let val = op.value.as_ref().unwrap_or(&Value::Null);
        if op_name == "remove" {
            match path.as_str() {
                "displayname" | "name.formatted" => full_name = None,
                "emails" | "emails.value" => email = None,
                _ => {}
            }
            continue;
        }
        if !path.is_empty() {
            match path.as_str() {
                "active" => {
                    if let Some(b) = parse_scim_bool(val) {
                        disabled = !b;
                    }
                }
                "username" => {
                    if let Some(s) = val.as_str().map(str::trim).filter(|s| !s.is_empty() && s.len() <= 128) {
                        username = s.to_string();
                    }
                }
                "externalid" => {
                    if let Some(s) = val.as_str() {
                        external_id = s.trim().to_string();
                    }
                }
                "displayname" | "name.formatted" => {
                    if let Some(s) = val.as_str() {
                        full_name = Some(s.trim().to_string()).filter(|s| !s.is_empty());
                    }
                }
                "name.givenname" | "name.familyname" => {
                    // Keep simple best-effort formatted name update when individual parts arrive.
                    if let Some(s) = val.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                        full_name = Some(match &full_name {
                            Some(cur) if !cur.contains(s) => format!("{cur} {s}"),
                            _ => s.to_string(),
                        });
                    }
                }
                p if p.starts_with("emails") => {
                    if let Some(s) = val.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                        email = Some(s.to_string());
                    } else if let Some(em) = extract_email_from_scim(&json!({ "emails": val })) {
                        email = Some(em);
                    }
                }
                _ => {}
            }
        } else if let Some(obj) = val.as_object() {
            if let Some(a) = obj.get("active").and_then(parse_scim_bool) {
                disabled = !a;
            }
            if let Some(u) = obj.get("userName").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty() && s.len() <= 128) {
                username = u.to_string();
            }
            if let Some(e) = obj.get("externalId").and_then(Value::as_str) {
                external_id = e.trim().to_string();
            }
            if let Some(dn) = extract_display_name_from_scim(val) {
                full_name = Some(dn);
            }
            if let Some(em) = extract_email_from_scim(val) {
                email = Some(em);
            }
        }
    }

    if apply_scim_user_update(
        &state,
        entity_id,
        &username,
        &external_id,
        full_name.as_deref(),
        email.as_deref(),
        disabled,
        existing.disabled != disabled,
        &actor,
        &actor_ip,
    )
    .await
    .is_err()
    {
        return scim_error(StatusCode::INTERNAL_SERVER_ERROR, "Failed to patch user.");
    }

    scim_json_response(
        StatusCode::OK,
        build_scim_user_json(
            entity_id,
            &username,
            &external_id,
            full_name.as_deref(),
            email.as_deref(),
            disabled,
        ),
    )
}

#[allow(clippy::too_many_arguments)]
async fn apply_scim_user_update(
    state: &AppState,
    entity_id: i32,
    username: &str,
    external_id: &str,
    full_name: Option<&str>,
    email: Option<&str>,
    disabled: bool,
    active_changed: bool,
    actor: &str,
    actor_ip: &str,
) -> Result<(), sqlx::Error> {
    let mut tx = state.db.begin().await?;
    sqlx::query("UPDATE guacamole_entity SET name = $2 WHERE entity_id = $1 AND type = 'USER'")
        .bind(entity_id)
        .bind(username)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        r#"
        UPDATE guacamole_user
        SET full_name = NULLIF($2, ''),
            email_address = NULLIF($3, ''),
            disabled = $4
        WHERE entity_id = $1
        "#,
    )
    .bind(entity_id)
    .bind(full_name.unwrap_or(""))
    .bind(email.unwrap_or(""))
    .bind(disabled)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        r#"
        INSERT INTO guac_ui_scim_mappings (entity_id, resource_type, external_id, updated_at)
        VALUES ($1, 'User', $2, NOW())
        ON CONFLICT (entity_id) DO UPDATE SET external_id = EXCLUDED.external_id, updated_at = NOW()
        "#,
    )
    .bind(entity_id)
    .bind(external_id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    if active_changed {
        state.invalidate_policy_cache().await;
        broadcast_policy_invalidate(state).await;
    }
    if disabled {
        terminate_all_user_sessions(
            state,
            username,
            actor,
            actor_ip,
            "User disabled via SCIM 2.0",
        )
        .await;
    }

    let event_type = if disabled && active_changed {
        "SCIM_USER_DEPROVISIONED"
    } else {
        "SCIM_USER_UPDATED"
    };
    record_audit_event(
        state,
        event_type,
        actor,
        actor_ip,
        "user",
        username,
        if disabled && active_changed {
            "Deprovisioned / disabled user via SCIM 2.0"
        } else {
            "Updated user via SCIM 2.0"
        },
        json!({ "entityId": entity_id, "externalId": external_id, "active": !disabled }),
    )
    .await;
    Ok(())
}

pub async fn delete_user(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Response {
    let (actor, actor_ip) = match authenticate_scim_bearer(&state, &headers).await {
        Ok(ok) => ok,
        Err(resp) => return resp,
    };
    let Ok(entity_id) = id.parse::<i32>() else {
        return scim_error(StatusCode::NOT_FOUND, "User not found.");
    };

    let deleted: Option<(String,)> = sqlx::query_as(
        "DELETE FROM guacamole_entity WHERE entity_id = $1 AND type = 'USER' RETURNING name",
    )
    .bind(entity_id)
    .fetch_optional(&state.db)
    .await
    .unwrap_or(None);

    let Some((username,)) = deleted else {
        return scim_error(StatusCode::NOT_FOUND, "User not found.");
    };
    let _ = sqlx::query("DELETE FROM guac_ui_scim_mappings WHERE entity_id = $1")
        .bind(entity_id)
        .execute(&state.db)
        .await;

    state.invalidate_policy_cache().await;
    broadcast_policy_invalidate(&state).await;
    terminate_all_user_sessions(
        &state,
        &username,
        &actor,
        &actor_ip,
        "User deleted via SCIM 2.0",
    )
    .await;

    record_audit_event(
        &state,
        "SCIM_USER_DELETED",
        &actor,
        &actor_ip,
        "user",
        &username,
        "Deleted user via SCIM 2.0",
        json!({ "entityId": entity_id }),
    )
    .await;

    StatusCode::NO_CONTENT.into_response()
}

// ---- SCIM 2.0 Groups --------------------------------------------------------

#[derive(FromRow)]
struct ScimGroupRow {
    entity_id: i32,
    user_group_id: i32,
    name: String,
    external_id: String,
}

async fn fetch_group_members(state: &AppState, user_group_id: i32) -> Vec<(i32, String)> {
    sqlx::query_as(
        r#"
        SELECT me.entity_id, me.name
        FROM guacamole_user_group_member m
        JOIN guacamole_entity me ON me.entity_id = m.member_entity_id
        WHERE m.user_group_id = $1
        ORDER BY me.entity_id ASC
        "#,
    )
    .bind(user_group_id)
    .fetch_all(&state.db)
    .await
    .unwrap_or_default()
}

async fn fetch_scim_group_by_id(state: &AppState, entity_id: i32) -> Result<Option<ScimGroupRow>, sqlx::Error> {
    sqlx::query_as(
        r#"
        SELECT e.entity_id,
               g.user_group_id,
               e.name,
               COALESCE(m.external_id, '') AS external_id
        FROM guacamole_entity e
        JOIN guacamole_user_group g ON g.entity_id = e.entity_id
        LEFT JOIN guac_ui_scim_mappings m ON m.entity_id = e.entity_id AND m.resource_type = 'Group'
        WHERE e.type = 'USER_GROUP' AND e.entity_id = $1
        "#,
    )
    .bind(entity_id)
    .fetch_optional(&state.db)
    .await
}

pub async fn list_groups(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<ScimListQuery>,
) -> Response {
    if let Err(resp) = authenticate_scim_bearer(&state, &headers).await {
        return resp;
    }
    let start_index = query.start_index.unwrap_or(1).max(1);
    let count = query.count.unwrap_or(100).clamp(0, 500);
    let offset = start_index - 1;
    let parsed_filter = query.filter.as_deref().and_then(parse_scim_filter);
    let (filter_attr, filter_val) = match parsed_filter {
        Some((a, v)) => (Some(a), Some(v)),
        None => (None, None),
    };

    let rows: Result<Vec<ScimGroupRow>, sqlx::Error> = sqlx::query_as(
        r#"
        SELECT e.entity_id,
               g.user_group_id,
               e.name,
               COALESCE(m.external_id, '') AS external_id
        FROM guacamole_entity e
        JOIN guacamole_user_group g ON g.entity_id = e.entity_id
        LEFT JOIN guac_ui_scim_mappings m ON m.entity_id = e.entity_id AND m.resource_type = 'Group'
        WHERE e.type = 'USER_GROUP'
          AND (
              $1::text IS NULL
              OR ($1 = 'displayname' AND LOWER(e.name) = LOWER($2))
              OR ($1 = 'externalid' AND COALESCE(m.external_id, '') = $2)
          )
        ORDER BY e.entity_id ASC
        "#,
    )
    .bind(&filter_attr)
    .bind(&filter_val)
    .fetch_all(&state.db)
    .await;

    let rows = match rows {
        Ok(r) => r,
        Err(_) => return scim_error(StatusCode::INTERNAL_SERVER_ERROR, "Failed to query groups."),
    };
    let total = rows.len();
    let mut resources = Vec::new();
    for r in rows.into_iter().skip(offset as usize).take(count as usize) {
        let members = fetch_group_members(&state, r.user_group_id).await;
        resources.push(build_scim_group_json(r.entity_id, &r.name, &r.external_id, members));
    }
    let items_per_page = resources.len();

    scim_json_response(
        StatusCode::OK,
        json!({
            "schemas": [SCIM_SCHEMA_LIST],
            "totalResults": total,
            "startIndex": start_index,
            "itemsPerPage": items_per_page,
            "Resources": resources,
        }),
    )
}

pub async fn get_group(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Response {
    if let Err(resp) = authenticate_scim_bearer(&state, &headers).await {
        return resp;
    }
    let Ok(entity_id) = id.parse::<i32>() else {
        return scim_error(StatusCode::NOT_FOUND, "Group not found.");
    };
    match fetch_scim_group_by_id(&state, entity_id).await {
        Ok(Some(r)) => {
            let members = fetch_group_members(&state, r.user_group_id).await;
            scim_json_response(
                StatusCode::OK,
                build_scim_group_json(r.entity_id, &r.name, &r.external_id, members),
            )
        }
        Ok(None) => scim_error(StatusCode::NOT_FOUND, "Group not found."),
        Err(_) => scim_error(StatusCode::INTERNAL_SERVER_ERROR, "Database error."),
    }
}

fn extract_member_ids_from_value(val: &Value) -> Vec<i32> {
    let mut ids = Vec::new();
    if let Some(arr) = val.as_array() {
        for item in arr {
            if let Some(id_str) = item.get("value").and_then(Value::as_str).or_else(|| item.as_str())
                && let Ok(id) = id_str.trim().parse::<i32>()
                    && !ids.contains(&id) {
                        ids.push(id);
                    }
        }
    } else if let Some(id_str) = val.get("value").and_then(Value::as_str).or_else(|| val.as_str())
        && let Ok(id) = id_str.trim().parse::<i32>() {
            ids.push(id);
        }
    ids
}

pub async fn create_group(
    State(state): State<AppState>,
    headers: HeaderMap,
    payload: Result<Json<ScimGroupPayload>, JsonRejection>,
) -> Response {
    let (actor, actor_ip) = match authenticate_scim_bearer(&state, &headers).await {
        Ok(ok) => ok,
        Err(resp) => return resp,
    };
    let Ok(Json(payload)) = payload else {
        return scim_error(StatusCode::BAD_REQUEST, "Malformed SCIM JSON payload.");
    };
    let display_name = payload
        .display_name
        .as_deref()
        .map(str::trim)
        .unwrap_or("");
    if display_name.is_empty() || display_name.len() > 128 {
        return scim_error(StatusCode::BAD_REQUEST, "displayName is required (1..128 chars).");
    }
    let external_id = payload
        .external_id
        .as_deref()
        .map(str::trim)
        .unwrap_or("");

    let mut tx: Transaction<'_, Postgres> = match state.db.begin().await {
        Ok(t) => t,
        Err(_) => return scim_error(StatusCode::INTERNAL_SERVER_ERROR, "Database error."),
    };

    let exists: Option<(i32,)> = sqlx::query_as(
        "SELECT entity_id FROM guacamole_entity WHERE type = 'USER_GROUP' AND LOWER(name) = LOWER($1)",
    )
    .bind(display_name)
    .fetch_optional(&mut *tx)
    .await
    .unwrap_or(None);
    if exists.is_some() {
        return scim_error(
            StatusCode::CONFLICT,
            format!("Group '{display_name}' already exists."),
        );
    }

    let Ok((entity_id, group_id, _)) = upsert_guac_group(&mut tx, display_name).await else {
        return scim_error(StatusCode::INTERNAL_SERVER_ERROR, "Failed to create group.");
    };
    if let Some(members_val) = payload.members.as_ref() {
        for member_id in extract_member_ids_from_value(members_val) {
            let _ = upsert_guac_membership(&mut tx, group_id, member_id).await;
        }
    }
    let _ = sqlx::query(
        r#"
        INSERT INTO guac_ui_scim_mappings (entity_id, resource_type, external_id, updated_at)
        VALUES ($1, 'Group', $2, NOW())
        ON CONFLICT (entity_id) DO UPDATE SET external_id = EXCLUDED.external_id, updated_at = NOW()
        "#,
    )
    .bind(entity_id)
    .bind(external_id)
    .execute(&mut *tx)
    .await;

    if tx.commit().await.is_err() {
        return scim_error(StatusCode::INTERNAL_SERVER_ERROR, "Database commit failed.");
    }

    state.invalidate_policy_cache().await;
    broadcast_policy_invalidate(&state).await;

    record_audit_event(
        &state,
        "SCIM_GROUP_PROVISIONED",
        &actor,
        &actor_ip,
        "group",
        display_name,
        "Provisioned group via SCIM 2.0",
        json!({ "entityId": entity_id, "externalId": external_id }),
    )
    .await;

    let members = fetch_group_members(&state, group_id).await;
    scim_json_response(
        StatusCode::CREATED,
        build_scim_group_json(entity_id, display_name, external_id, members),
    )
}

pub async fn replace_group(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    payload: Result<Json<ScimGroupPayload>, JsonRejection>,
) -> Response {
    let (actor, actor_ip) = match authenticate_scim_bearer(&state, &headers).await {
        Ok(ok) => ok,
        Err(resp) => return resp,
    };
    let Ok(entity_id) = id.parse::<i32>() else {
        return scim_error(StatusCode::NOT_FOUND, "Group not found.");
    };
    let Ok(Json(payload)) = payload else {
        return scim_error(StatusCode::BAD_REQUEST, "Malformed SCIM JSON payload.");
    };
    let Some(existing) = fetch_scim_group_by_id(&state, entity_id).await.ok().flatten() else {
        return scim_error(StatusCode::NOT_FOUND, "Group not found.");
    };

    let display_name = payload
        .display_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 128)
        .unwrap_or(&existing.name)
        .to_string();
    let external_id = payload
        .external_id
        .as_deref()
        .map(str::trim)
        .unwrap_or(&existing.external_id)
        .to_string();

    let mut tx = match state.db.begin().await {
        Ok(t) => t,
        Err(_) => return scim_error(StatusCode::INTERNAL_SERVER_ERROR, "Database error."),
    };
    let _ = sqlx::query("UPDATE guacamole_entity SET name = $2 WHERE entity_id = $1 AND type = 'USER_GROUP'")
        .bind(entity_id)
        .bind(&display_name)
        .execute(&mut *tx)
        .await;
    if let Some(members_val) = payload.members.as_ref() {
        let _ = sqlx::query("DELETE FROM guacamole_user_group_member WHERE user_group_id = $1")
            .bind(existing.user_group_id)
            .execute(&mut *tx)
            .await;
        for mid in extract_member_ids_from_value(members_val) {
            let _ = upsert_guac_membership(&mut tx, existing.user_group_id, mid).await;
        }
    }
    let _ = sqlx::query(
        r#"
        INSERT INTO guac_ui_scim_mappings (entity_id, resource_type, external_id, updated_at)
        VALUES ($1, 'Group', $2, NOW())
        ON CONFLICT (entity_id) DO UPDATE SET external_id = EXCLUDED.external_id, updated_at = NOW()
        "#,
    )
    .bind(entity_id)
    .bind(&external_id)
    .execute(&mut *tx)
    .await;
    if tx.commit().await.is_err() {
        return scim_error(StatusCode::INTERNAL_SERVER_ERROR, "Database commit failed.");
    }

    state.invalidate_policy_cache().await;
    broadcast_policy_invalidate(&state).await;

    record_audit_event(
        &state,
        "SCIM_GROUP_UPDATED",
        &actor,
        &actor_ip,
        "group",
        &display_name,
        "Replaced group via SCIM 2.0",
        json!({ "entityId": entity_id, "externalId": external_id }),
    )
    .await;

    let members = fetch_group_members(&state, existing.user_group_id).await;
    scim_json_response(
        StatusCode::OK,
        build_scim_group_json(entity_id, &display_name, &external_id, members),
    )
}

pub async fn patch_group(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    payload: Result<Json<ScimPatchPayload>, JsonRejection>,
) -> Response {
    let (actor, actor_ip) = match authenticate_scim_bearer(&state, &headers).await {
        Ok(ok) => ok,
        Err(resp) => return resp,
    };
    let Ok(entity_id) = id.parse::<i32>() else {
        return scim_error(StatusCode::NOT_FOUND, "Group not found.");
    };
    let Ok(Json(payload)) = payload else {
        return scim_error(StatusCode::BAD_REQUEST, "Malformed SCIM PatchOp payload.");
    };
    if payload.operations.len() > 200 {
        return scim_error(StatusCode::BAD_REQUEST, "Too many SCIM PatchOp operations (max 200).");
    }
    let Some(existing) = fetch_scim_group_by_id(&state, entity_id).await.ok().flatten() else {
        return scim_error(StatusCode::NOT_FOUND, "Group not found.");
    };

    let mut display_name = existing.name.clone();
    let mut external_id = existing.external_id.clone();

    let mut tx = match state.db.begin().await {
        Ok(t) => t,
        Err(_) => return scim_error(StatusCode::INTERNAL_SERVER_ERROR, "Database error."),
    };

    for op in &payload.operations {
        let op_name = op.op.as_deref().unwrap_or("").to_ascii_lowercase();
        let raw_path = op.path.as_deref().unwrap_or("").trim();
        let path = raw_path.to_ascii_lowercase();
        let val = op.value.as_ref().unwrap_or(&Value::Null);

        if op_name == "remove" {
            if let Some(filter_mid) = extract_member_filter_id(raw_path) {
                if let Ok(mid) = filter_mid.parse::<i32>() {
                    let _ = sqlx::query(
                        "DELETE FROM guacamole_user_group_member WHERE user_group_id = $1 AND member_entity_id = $2",
                    )
                    .bind(existing.user_group_id)
                    .bind(mid)
                    .execute(&mut *tx)
                    .await;
                }
            } else if path == "members" {
                let ids = extract_member_ids_from_value(val);
                if ids.is_empty() {
                    let _ = sqlx::query(
                        "DELETE FROM guacamole_user_group_member WHERE user_group_id = $1",
                    )
                    .bind(existing.user_group_id)
                    .execute(&mut *tx)
                    .await;
                } else {
                    for mid in ids {
                        let _ = sqlx::query(
                            "DELETE FROM guacamole_user_group_member WHERE user_group_id = $1 AND member_entity_id = $2",
                        )
                        .bind(existing.user_group_id)
                        .bind(mid)
                        .execute(&mut *tx)
                        .await;
                    }
                }
            }
            continue;
        }

        if path == "displayname" {
            if let Some(s) = val.as_str().map(str::trim).filter(|s| !s.is_empty() && s.len() <= 128) {
                display_name = s.to_string();
            }
        } else if path == "externalid" {
            if let Some(s) = val.as_str() {
                external_id = s.trim().to_string();
            }
        } else if path == "members" {
            if op_name == "replace" {
                let _ = sqlx::query(
                    "DELETE FROM guacamole_user_group_member WHERE user_group_id = $1",
                )
                .bind(existing.user_group_id)
                .execute(&mut *tx)
                .await;
            }
            for mid in extract_member_ids_from_value(val) {
                let _ = upsert_guac_membership(&mut tx, existing.user_group_id, mid).await;
            }
        } else if path.is_empty()
            && let Some(obj) = val.as_object()
        {
            if let Some(s) = obj.get("displayName").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty() && s.len() <= 128) {
                display_name = s.to_string();
            }
            if let Some(s) = obj.get("externalId").and_then(Value::as_str) {
                external_id = s.trim().to_string();
            }
            if let Some(members_val) = obj.get("members") {
                if op_name == "replace" {
                    let _ = sqlx::query(
                        "DELETE FROM guacamole_user_group_member WHERE user_group_id = $1",
                    )
                    .bind(existing.user_group_id)
                    .execute(&mut *tx)
                    .await;
                }
                for mid in extract_member_ids_from_value(members_val) {
                    let _ = upsert_guac_membership(&mut tx, existing.user_group_id, mid).await;
                }
            }
        }
    }

    let _ = sqlx::query("UPDATE guacamole_entity SET name = $2 WHERE entity_id = $1 AND type = 'USER_GROUP'")
        .bind(entity_id)
        .bind(&display_name)
        .execute(&mut *tx)
        .await;
    let _ = sqlx::query(
        r#"
        INSERT INTO guac_ui_scim_mappings (entity_id, resource_type, external_id, updated_at)
        VALUES ($1, 'Group', $2, NOW())
        ON CONFLICT (entity_id) DO UPDATE SET external_id = EXCLUDED.external_id, updated_at = NOW()
        "#,
    )
    .bind(entity_id)
    .bind(&external_id)
    .execute(&mut *tx)
    .await;

    if tx.commit().await.is_err() {
        return scim_error(StatusCode::INTERNAL_SERVER_ERROR, "Database commit failed.");
    }

    state.invalidate_policy_cache().await;
    broadcast_policy_invalidate(&state).await;

    record_audit_event(
        &state,
        "SCIM_GROUP_UPDATED",
        &actor,
        &actor_ip,
        "group",
        &display_name,
        "Patched group via SCIM 2.0",
        json!({ "entityId": entity_id, "externalId": external_id }),
    )
    .await;

    let members = fetch_group_members(&state, existing.user_group_id).await;
    scim_json_response(
        StatusCode::OK,
        build_scim_group_json(entity_id, &display_name, &external_id, members),
    )
}

pub async fn delete_group(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Response {
    let (actor, actor_ip) = match authenticate_scim_bearer(&state, &headers).await {
        Ok(ok) => ok,
        Err(resp) => return resp,
    };
    let Ok(entity_id) = id.parse::<i32>() else {
        return scim_error(StatusCode::NOT_FOUND, "Group not found.");
    };

    let deleted: Option<(String,)> = sqlx::query_as(
        "DELETE FROM guacamole_entity WHERE entity_id = $1 AND type = 'USER_GROUP' RETURNING name",
    )
    .bind(entity_id)
    .fetch_optional(&state.db)
    .await
    .unwrap_or(None);

    let Some((name,)) = deleted else {
        return scim_error(StatusCode::NOT_FOUND, "Group not found.");
    };
    let _ = sqlx::query("DELETE FROM guac_ui_scim_mappings WHERE entity_id = $1")
        .bind(entity_id)
        .execute(&state.db)
        .await;

    state.invalidate_policy_cache().await;
    broadcast_policy_invalidate(&state).await;

    record_audit_event(
        &state,
        "SCIM_GROUP_DELETED",
        &actor,
        &actor_ip,
        "group",
        &name,
        "Deleted group via SCIM 2.0",
        json!({ "entityId": entity_id }),
    )
    .await;

    StatusCode::NO_CONTENT.into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_scim_equality_filters() {
        assert_eq!(
            parse_scim_filter(r#"userName eq "alice""#),
            Some(("username".into(), "alice".into()))
        );
        assert_eq!(
            parse_scim_filter(r#"externalId EQ "ext-99""#),
            Some(("externalid".into(), "ext-99".into()))
        );
        assert_eq!(
            parse_scim_filter(r#"emails.value eq "alice@example.com""#),
            Some(("emails.value".into(), "alice@example.com".into()))
        );
        assert_eq!(parse_scim_filter("invalid"), None);
    }

    #[test]
    fn parses_entra_and_okta_scim_patch_quirks() {
        assert_eq!(parse_scim_bool(&json!(false)), Some(false));
        assert_eq!(parse_scim_bool(&json!("False")), Some(false));
        assert_eq!(parse_scim_bool(&json!("true")), Some(true));
        assert_eq!(parse_scim_bool(&json!("maybe")), None);

        assert_eq!(
            extract_member_filter_id(r#"members[value eq "12"]"#),
            Some("12".into())
        );
        assert_eq!(
            extract_member_filter_id("members[value eq '42']"),
            Some("42".into())
        );
        assert_eq!(extract_member_filter_id("members"), None);
    }

    #[test]
    fn builds_scim_user_and_group_resources() {
        let user = build_scim_user_json(
            7,
            "alice",
            "ext-7",
            Some("Alice Smith"),
            Some("alice@example.com"),
            false,
        );
        assert_eq!(user["id"], "7");
        assert_eq!(user["active"], true);
        assert_eq!(user["externalId"], "ext-7");
        assert_eq!(user["emails"][0]["value"], "alice@example.com");

        let grp = build_scim_group_json(3, "bastion-soc", "grp-3", vec![(7, "alice".into())]);
        assert_eq!(grp["id"], "3");
        assert_eq!(grp["members"][0]["value"], "7");
        assert_eq!(grp["members"][0]["display"], "alice");
    }

    #[test]
    fn deserializes_typed_scim_user_and_patch_payloads() {
        let user: ScimUserPayload = serde_json::from_value(json!({
            "userName": "alice",
            "externalId": "ext-1",
            "name": { "formatted": "Alice Smith" },
            "emails": [{ "value": "alice@example.com", "primary": true }],
            "active": "False"
        }))
        .unwrap();
        assert_eq!(user.user_name.as_deref(), Some("alice"));
        assert_eq!(user.display_name_value().as_deref(), Some("Alice Smith"));
        assert_eq!(user.email_value().as_deref(), Some("alice@example.com"));
        assert_eq!(user.active.as_ref().and_then(parse_scim_bool), Some(false));

        let patch: ScimPatchPayload = serde_json::from_value(json!({
            "Operations": [{ "op": "Replace", "path": "active", "value": "False" }]
        }))
        .unwrap();
        assert_eq!(patch.operations.len(), 1);
        assert_eq!(patch.operations[0].path.as_deref(), Some("active"));
    }
}
