use std::collections::{BTreeSet, HashMap};

use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{FromRow, Postgres, Transaction};
use uuid::Uuid;

use crate::{
    auth::{AuthenticatedUser, RolesManageUser, extract_client_ip},
    cluster::broadcast_policy_invalidate,
    error::{ApiError, ApiResult},
    rbac::{
        PERMISSION_CATALOG, PermissionMeta, has_active_system_admin_tx,
        normalize_and_validate_permissions, sync_subject_system_permissions_tx, validate_role_slug,
    },
    routes::audit::record_audit_event,
    state::AppState,
};

/// Prevent non-`ADMINISTER` callers with `roles.manage` from granting, modifying,
/// or revoking permissions they do not themselves hold.
fn ensure_no_privilege_escalation(caller: &AuthenticatedUser, perms: &[String]) -> ApiResult<()> {
    if caller.is_admin {
        return Ok(());
    }
    for perm in perms {
        if !caller.has_permission(perm) {
            return Err(ApiError::Forbidden(format!(
                "Cannot manage role containing permission '{perm}' that you do not hold."
            )));
        }
    }
    Ok(())
}

#[derive(FromRow)]
struct RoleRow {
    id: String,
    slug: String,
    name: String,
    description: String,
    is_system: bool,
    permissions: Vec<String>,
    created_by: Option<String>,
    updated_by: Option<String>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoleDto {
    pub id: String,
    pub slug: String,
    pub name: String,
    pub description: String,
    pub is_system: bool,
    pub permissions: Vec<String>,
    pub assigned_users: Vec<String>,
    pub assigned_groups: Vec<String>,
    pub created_by: Option<String>,
    pub updated_by: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertRoleRequest {
    pub slug: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub permissions: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateRoleAssignmentsRequest {
    #[serde(default)]
    pub users: Vec<String>,
    #[serde(default)]
    pub groups: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubjectRolesPayload {
    #[serde(default)]
    pub role_ids: Vec<String>,
}

fn normalize_subjects(raw: &[String]) -> ApiResult<Vec<String>> {
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    for item in raw {
        let trimmed = item.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.len() > 128 {
            return Err(ApiError::BadRequest(format!(
                "Subject name '{trimmed}' exceeds 128 characters."
            )));
        }
        let key = trimmed.to_ascii_lowercase();
        if seen.insert(key) {
            out.push(trimmed.to_string());
        }
    }
    if out.len() > 500 {
        return Err(ApiError::BadRequest(
            "A maximum of 500 subjects may be assigned per role.".into(),
        ));
    }
    Ok(out)
}

fn validate_role_name_and_desc(name: &str, desc: &str) -> ApiResult<(String, String)> {
    let clean_name = name.trim();
    if clean_name.is_empty() || clean_name.len() > 100 {
        return Err(ApiError::BadRequest(
            "Role name must be between 1 and 100 characters.".into(),
        ));
    }
    let clean_desc = desc.trim();
    if clean_desc.len() > 400 {
        return Err(ApiError::BadRequest(
            "Role description must be 400 characters or fewer.".into(),
        ));
    }
    Ok((clean_name.to_string(), clean_desc.to_string()))
}

fn normalize_subject_type(raw: &str) -> ApiResult<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "user" | "users" => Ok("user"),
        "group" | "groups" => Ok("group"),
        _ => Err(ApiError::BadRequest(
            "Subject type must be 'user' or 'group'.".into(),
        )),
    }
}

async fn load_role_dto(state: &AppState, role: RoleRow) -> ApiResult<RoleDto> {
    let assigns: Vec<(String, String)> = sqlx::query_as(
        r#"
        SELECT subject_type, subject_name
        FROM guac_ui_role_assignments
        WHERE role_id = $1
        ORDER BY subject_type ASC, LOWER(subject_name) ASC
        "#,
    )
    .bind(&role.id)
    .fetch_all(&state.db)
    .await?;

    let mut assigned_users = Vec::new();
    let mut assigned_groups = Vec::new();
    for (stype, sname) in assigns {
        if stype == "user" {
            assigned_users.push(sname);
        } else {
            assigned_groups.push(sname);
        }
    }

    Ok(RoleDto {
        id: role.id,
        slug: role.slug,
        name: role.name,
        description: role.description,
        is_system: role.is_system,
        permissions: role.permissions,
        assigned_users,
        assigned_groups,
        created_by: role.created_by,
        updated_by: role.updated_by,
        created_at: role.created_at,
        updated_at: role.updated_at,
    })
}

/// GET /custom-api/roles/permissions
pub async fn list_permissions(
    RolesManageUser(_user): RolesManageUser,
) -> Json<&'static [PermissionMeta]> {
    Json(PERMISSION_CATALOG)
}

/// GET /custom-api/roles
pub async fn list_roles(
    State(state): State<AppState>,
    RolesManageUser(_user): RolesManageUser,
) -> ApiResult<Json<Vec<RoleDto>>> {
    let rows: Vec<RoleRow> = sqlx::query_as(
        r#"
        SELECT id, slug, name, description, is_system, permissions,
               created_by, updated_by, created_at, updated_at
        FROM guac_ui_roles
        ORDER BY is_system DESC, LOWER(name) ASC
        "#,
    )
    .fetch_all(&state.db)
    .await?;

    let assigns: Vec<(String, String, String)> = sqlx::query_as(
        r#"
        SELECT role_id, subject_type, subject_name
        FROM guac_ui_role_assignments
        ORDER BY LOWER(subject_name) ASC
        "#,
    )
    .fetch_all(&state.db)
    .await?;

    let mut users_map: HashMap<String, Vec<String>> = HashMap::new();
    let mut groups_map: HashMap<String, Vec<String>> = HashMap::new();
    for (rid, stype, sname) in assigns {
        if stype == "user" {
            users_map.entry(rid).or_default().push(sname);
        } else {
            groups_map.entry(rid).or_default().push(sname);
        }
    }

    let dtos = rows
        .into_iter()
        .map(|r| {
            let assigned_users = users_map.remove(&r.id).unwrap_or_default();
            let assigned_groups = groups_map.remove(&r.id).unwrap_or_default();
            RoleDto {
                id: r.id,
                slug: r.slug,
                name: r.name,
                description: r.description,
                is_system: r.is_system,
                permissions: r.permissions,
                assigned_users,
                assigned_groups,
                created_by: r.created_by,
                updated_by: r.updated_by,
                created_at: r.created_at,
                updated_at: r.updated_at,
            }
        })
        .collect();

    Ok(Json(dtos))
}

/// POST /custom-api/roles
pub async fn create_role(
    State(state): State<AppState>,
    headers: HeaderMap,
    RolesManageUser(user): RolesManageUser,
    Json(payload): Json<UpsertRoleRequest>,
) -> ApiResult<(StatusCode, Json<RoleDto>)> {
    let slug = validate_role_slug(&payload.slug)?;
    if slug == "system-admin" {
        return Err(ApiError::BadRequest(
            "Role slug 'system-admin' is reserved.".into(),
        ));
    }
    let (name, description) = validate_role_name_and_desc(&payload.name, &payload.description)?;
    let permissions = normalize_and_validate_permissions(&payload.permissions)?;
    ensure_no_privilege_escalation(&user, &permissions)?;
    let id = format!("role-{}", Uuid::new_v4().simple());

    let exists: Option<String> =
        sqlx::query_scalar("SELECT id FROM guac_ui_roles WHERE LOWER(slug) = LOWER($1)")
            .bind(&slug)
            .fetch_optional(&state.db)
            .await?;
    if exists.is_some() {
        return Err(ApiError::BadRequest(format!(
            "A role with slug '{slug}' already exists."
        )));
    }

    let row: RoleRow = sqlx::query_as(
        r#"
        INSERT INTO guac_ui_roles (
            id, slug, name, description, is_system, permissions, created_by, updated_by
        )
        VALUES ($1, $2, $3, $4, FALSE, $5, $6, $6)
        RETURNING id, slug, name, description, is_system, permissions,
                  created_by, updated_by, created_at, updated_at
        "#,
    )
    .bind(&id)
    .bind(&slug)
    .bind(&name)
    .bind(&description)
    .bind(&permissions)
    .bind(&user.username)
    .fetch_one(&state.db)
    .await?;

    state.invalidate_policy_cache().await;
    broadcast_policy_invalidate(&state).await;

    let actor_ip = extract_client_ip(&headers);
    record_audit_event(
        &state,
        "ROLE_CREATED",
        &user.username,
        &actor_ip,
        "role",
        &row.name,
        "Created custom Bastion role",
        json!({
            "roleId": row.id,
            "slug": row.slug,
            "permissions": row.permissions,
        }),
    )
    .await;

    Ok((StatusCode::CREATED, Json(load_role_dto(&state, row).await?)))
}

/// PUT /custom-api/roles/{id}
pub async fn update_role(
    State(state): State<AppState>,
    headers: HeaderMap,
    RolesManageUser(user): RolesManageUser,
    Path(id): Path<String>,
    Json(payload): Json<UpsertRoleRequest>,
) -> ApiResult<Json<RoleDto>> {
    let existing: Option<RoleRow> = sqlx::query_as(
        r#"
        SELECT id, slug, name, description, is_system, permissions,
               created_by, updated_by, created_at, updated_at
        FROM guac_ui_roles
        WHERE id = $1
        "#,
    )
    .bind(&id)
    .fetch_optional(&state.db)
    .await?;

    let existing = existing.ok_or_else(|| ApiError::NotFound(format!("Role '{id}' not found.")))?;
    if existing.is_system {
        return Err(ApiError::BadRequest(
            "Built-in system roles cannot be modified. Clone this role to customize its permissions, or edit its user/group assignments."
                .into(),
        ));
    }

    let slug = validate_role_slug(&payload.slug)?;
    if slug == "system-admin" {
        return Err(ApiError::BadRequest(
            "Role slug 'system-admin' is reserved.".into(),
        ));
    }
    let (name, description) = validate_role_name_and_desc(&payload.name, &payload.description)?;
    let permissions = normalize_and_validate_permissions(&payload.permissions)?;
    ensure_no_privilege_escalation(&user, &existing.permissions)?;
    ensure_no_privilege_escalation(&user, &permissions)?;

    let clash: Option<String> = sqlx::query_scalar(
        "SELECT id FROM guac_ui_roles WHERE LOWER(slug) = LOWER($1) AND id <> $2",
    )
    .bind(&slug)
    .bind(&id)
    .fetch_optional(&state.db)
    .await?;
    if clash.is_some() {
        return Err(ApiError::BadRequest(format!(
            "Another role already uses slug '{slug}'."
        )));
    }

    let mut tx: Transaction<'_, Postgres> = state.db.begin().await?;
    let had_admin = has_active_system_admin_tx(&mut tx).await?;

    let row: RoleRow = sqlx::query_as(
        r#"
        UPDATE guac_ui_roles
        SET slug = $2,
            name = $3,
            description = $4,
            permissions = $5,
            updated_by = $6,
            updated_at = NOW()
        WHERE id = $1
        RETURNING id, slug, name, description, is_system, permissions,
                  created_by, updated_by, created_at, updated_at
        "#,
    )
    .bind(&id)
    .bind(&slug)
    .bind(&name)
    .bind(&description)
    .bind(&permissions)
    .bind(&user.username)
    .fetch_one(&mut *tx)
    .await?;

    let affected: Vec<(String, String)> = sqlx::query_as(
        r#"
        SELECT subject_type, subject_name
        FROM guac_ui_role_assignments
        WHERE role_id = $1
        "#,
    )
    .bind(&id)
    .fetch_all(&mut *tx)
    .await?;

    for (stype, sname) in affected {
        sync_subject_system_permissions_tx(&mut tx, &stype, &sname).await?;
    }

    if had_admin && !has_active_system_admin_tx(&mut tx).await? {
        return Err(ApiError::BadRequest(
            "Cannot remove the last active System Administrator.".into(),
        ));
    }
    tx.commit().await?;

    state.invalidate_policy_cache().await;
    broadcast_policy_invalidate(&state).await;

    let actor_ip = extract_client_ip(&headers);
    record_audit_event(
        &state,
        "ROLE_UPDATED",
        &user.username,
        &actor_ip,
        "role",
        &row.name,
        "Updated custom Bastion role",
        json!({
            "roleId": row.id,
            "slug": row.slug,
            "permissions": row.permissions,
        }),
    )
    .await;

    Ok(Json(load_role_dto(&state, row).await?))
}

/// DELETE /custom-api/roles/{id}
pub async fn delete_role(
    State(state): State<AppState>,
    headers: HeaderMap,
    RolesManageUser(user): RolesManageUser,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    let existing: Option<(String, String, bool, Vec<String>)> = sqlx::query_as(
        "SELECT slug, name, is_system, permissions FROM guac_ui_roles WHERE id = $1",
    )
    .bind(&id)
    .fetch_optional(&state.db)
    .await?;

    let (slug, name, is_system, existing_perms) =
        existing.ok_or_else(|| ApiError::NotFound(format!("Role '{id}' not found.")))?;
    if is_system {
        return Err(ApiError::BadRequest(
            "Built-in system roles cannot be deleted.".into(),
        ));
    }
    ensure_no_privilege_escalation(&user, &existing_perms)?;

    let mut tx: Transaction<'_, Postgres> = state.db.begin().await?;
    let had_admin = has_active_system_admin_tx(&mut tx).await?;

    let affected: Vec<(String, String)> = sqlx::query_as(
        r#"
        SELECT subject_type, subject_name
        FROM guac_ui_role_assignments
        WHERE role_id = $1
        "#,
    )
    .bind(&id)
    .fetch_all(&mut *tx)
    .await?;

    sqlx::query("DELETE FROM guac_ui_roles WHERE id = $1")
        .bind(&id)
        .execute(&mut *tx)
        .await?;

    for (stype, sname) in affected {
        sync_subject_system_permissions_tx(&mut tx, &stype, &sname).await?;
    }

    if had_admin && !has_active_system_admin_tx(&mut tx).await? {
        return Err(ApiError::BadRequest(
            "Cannot remove the last active System Administrator.".into(),
        ));
    }
    tx.commit().await?;

    state.invalidate_policy_cache().await;
    broadcast_policy_invalidate(&state).await;

    let actor_ip = extract_client_ip(&headers);
    record_audit_event(
        &state,
        "ROLE_DELETED",
        &user.username,
        &actor_ip,
        "role",
        &name,
        "Deleted custom Bastion role",
        json!({ "roleId": id, "slug": slug }),
    )
    .await;

    Ok(StatusCode::NO_CONTENT)
}

/// PUT /custom-api/roles/{id}/assignments
pub async fn update_role_assignments(
    State(state): State<AppState>,
    headers: HeaderMap,
    RolesManageUser(user): RolesManageUser,
    Path(id): Path<String>,
    Json(payload): Json<UpdateRoleAssignmentsRequest>,
) -> ApiResult<Json<RoleDto>> {
    let users = normalize_subjects(&payload.users)?;
    let groups = normalize_subjects(&payload.groups)?;

    let role: Option<RoleRow> = sqlx::query_as(
        r#"
        SELECT id, slug, name, description, is_system, permissions,
               created_by, updated_by, created_at, updated_at
        FROM guac_ui_roles
        WHERE id = $1
        "#,
    )
    .bind(&id)
    .fetch_optional(&state.db)
    .await?;
    let role = role.ok_or_else(|| ApiError::NotFound(format!("Role '{id}' not found.")))?;
    ensure_no_privilege_escalation(&user, &role.permissions)?;

    let mut tx: Transaction<'_, Postgres> = state.db.begin().await?;
    let had_admin = has_active_system_admin_tx(&mut tx).await?;

    let old_assigns: Vec<(String, String)> = sqlx::query_as(
        "SELECT subject_type, subject_name FROM guac_ui_role_assignments WHERE role_id = $1",
    )
    .bind(&id)
    .fetch_all(&mut *tx)
    .await?;

    let mut affected: BTreeSet<(String, String)> = BTreeSet::new();
    for (stype, sname) in old_assigns {
        affected.insert((stype, sname));
    }
    for u in &users {
        affected.insert(("user".to_string(), u.clone()));
    }
    for g in &groups {
        affected.insert(("group".to_string(), g.clone()));
    }

    sqlx::query("DELETE FROM guac_ui_role_assignments WHERE role_id = $1")
        .bind(&id)
        .execute(&mut *tx)
        .await?;

    for u in &users {
        sqlx::query(
            r#"
            INSERT INTO guac_ui_role_assignments (role_id, subject_type, subject_name, created_by)
            VALUES ($1, 'user', $2, $3)
            ON CONFLICT (role_id, subject_type, subject_name) DO NOTHING
            "#,
        )
        .bind(&id)
        .bind(u)
        .bind(&user.username)
        .execute(&mut *tx)
        .await?;
    }
    for g in &groups {
        sqlx::query(
            r#"
            INSERT INTO guac_ui_role_assignments (role_id, subject_type, subject_name, created_by)
            VALUES ($1, 'group', $2, $3)
            ON CONFLICT (role_id, subject_type, subject_name) DO NOTHING
            "#,
        )
        .bind(&id)
        .bind(g)
        .bind(&user.username)
        .execute(&mut *tx)
        .await?;
    }

    for (stype, sname) in affected {
        sync_subject_system_permissions_tx(&mut tx, &stype, &sname).await?;
    }

    if had_admin && !has_active_system_admin_tx(&mut tx).await? {
        return Err(ApiError::BadRequest(
            "Cannot remove the last active System Administrator.".into(),
        ));
    }
    tx.commit().await?;

    state.invalidate_policy_cache().await;
    broadcast_policy_invalidate(&state).await;

    let actor_ip = extract_client_ip(&headers);
    record_audit_event(
        &state,
        "ROLE_ASSIGNMENTS_UPDATED",
        &user.username,
        &actor_ip,
        "role",
        &role.name,
        "Updated Bastion role assignments",
        json!({
            "roleId": role.id,
            "slug": role.slug,
            "users": users,
            "groups": groups,
        }),
    )
    .await;

    Ok(Json(load_role_dto(&state, role).await?))
}

/// GET /custom-api/roles/by-subject/{subject_type}/{subject_name}
pub async fn get_subject_roles(
    State(state): State<AppState>,
    RolesManageUser(_user): RolesManageUser,
    Path((raw_type, raw_name)): Path<(String, String)>,
) -> ApiResult<Json<SubjectRolesPayload>> {
    let stype = normalize_subject_type(&raw_type)?;
    let sname = raw_name.trim();
    if sname.is_empty() || sname.len() > 128 {
        return Err(ApiError::BadRequest("Invalid subject name.".into()));
    }

    let role_ids: Vec<String> = sqlx::query_scalar(
        r#"
        SELECT role_id
        FROM guac_ui_role_assignments
        WHERE subject_type = $1 AND LOWER(subject_name) = LOWER($2)
        ORDER BY role_id ASC
        "#,
    )
    .bind(stype)
    .bind(sname)
    .fetch_all(&state.db)
    .await?;

    Ok(Json(SubjectRolesPayload { role_ids }))
}

/// PUT /custom-api/roles/by-subject/{subject_type}/{subject_name}
pub async fn update_subject_roles(
    State(state): State<AppState>,
    headers: HeaderMap,
    RolesManageUser(user): RolesManageUser,
    Path((raw_type, raw_name)): Path<(String, String)>,
    Json(payload): Json<SubjectRolesPayload>,
) -> ApiResult<Json<SubjectRolesPayload>> {
    let stype = normalize_subject_type(&raw_type)?;
    let sname = raw_name.trim();
    if sname.is_empty() || sname.len() > 128 {
        return Err(ApiError::BadRequest("Invalid subject name.".into()));
    }

    let mut unique_ids = BTreeSet::new();
    for rid in payload.role_ids {
        let trimmed = rid.trim();
        if !trimmed.is_empty() {
            unique_ids.insert(trimmed.to_string());
        }
    }
    let role_ids: Vec<String> = unique_ids.into_iter().collect();

    if !role_ids.is_empty() {
        let found: Vec<String> =
            sqlx::query_scalar("SELECT id FROM guac_ui_roles WHERE id = ANY($1)")
                .bind(&role_ids)
                .fetch_all(&state.db)
                .await?;
        if found.len() != role_ids.len() {
            return Err(ApiError::BadRequest(
                "One or more specified role IDs do not exist.".into(),
            ));
        }
    }

    let mut tx: Transaction<'_, Postgres> = state.db.begin().await?;
    let had_admin = has_active_system_admin_tx(&mut tx).await?;

    let existing_role_rows: Vec<(String, Vec<String>)> = sqlx::query_as(
        r#"
        SELECT r.id, r.permissions
        FROM guac_ui_role_assignments a
        JOIN guac_ui_roles r ON r.id = a.role_id
        WHERE a.subject_type = $1 AND LOWER(a.subject_name) = LOWER($2)
        "#,
    )
    .bind(stype)
    .bind(sname)
    .fetch_all(&mut *tx)
    .await?;

    let new_role_set: BTreeSet<&str> = role_ids.iter().map(String::as_str).collect();
    let old_role_set: BTreeSet<&str> = existing_role_rows
        .iter()
        .map(|(rid, _)| rid.as_str())
        .collect();

    if !user.is_admin {
        // Reject removing any existing role containing permissions the caller lacks.
        for (rid, perms) in &existing_role_rows {
            if !new_role_set.contains(rid.as_str()) {
                ensure_no_privilege_escalation(&user, perms)?;
            }
        }
        // Reject adding any new role containing permissions the caller lacks.
        let added_ids: Vec<String> = role_ids
            .iter()
            .filter(|rid| !old_role_set.contains(rid.as_str()))
            .cloned()
            .collect();
        if !added_ids.is_empty() {
            let added_perms: Vec<(Vec<String>,)> =
                sqlx::query_as("SELECT permissions FROM guac_ui_roles WHERE id = ANY($1)")
                    .bind(&added_ids)
                    .fetch_all(&mut *tx)
                    .await?;
            for (perms,) in added_perms {
                ensure_no_privilege_escalation(&user, &perms)?;
            }
        }
    }

    sqlx::query(
        r#"
        DELETE FROM guac_ui_role_assignments
        WHERE subject_type = $1 AND LOWER(subject_name) = LOWER($2)
        "#,
    )
    .bind(stype)
    .bind(sname)
    .execute(&mut *tx)
    .await?;

    for rid in &role_ids {
        sqlx::query(
            r#"
            INSERT INTO guac_ui_role_assignments (role_id, subject_type, subject_name, created_by)
            VALUES ($1, $2, $3, $4)
            ON CONFLICT (role_id, subject_type, subject_name) DO NOTHING
            "#,
        )
        .bind(rid)
        .bind(stype)
        .bind(sname)
        .bind(&user.username)
        .execute(&mut *tx)
        .await?;
    }

    sync_subject_system_permissions_tx(&mut tx, stype, sname).await?;

    if had_admin && !has_active_system_admin_tx(&mut tx).await? {
        return Err(ApiError::BadRequest(
            "Cannot remove the last active System Administrator.".into(),
        ));
    }
    tx.commit().await?;

    state.invalidate_policy_cache().await;
    broadcast_policy_invalidate(&state).await;

    let actor_ip = extract_client_ip(&headers);
    record_audit_event(
        &state,
        "ROLE_ASSIGNMENTS_UPDATED",
        &user.username,
        &actor_ip,
        stype,
        sname,
        "Updated Bastion role assignments for subject",
        json!({
            "subjectType": stype,
            "subjectName": sname,
            "roleIds": role_ids,
        }),
    )
    .await;

    Ok(Json(SubjectRolesPayload { role_ids }))
}
