use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
};
use chrono::{DateTime, Utc};
use serde_json::{Value, json};
use sqlx::FromRow;
use uuid::Uuid;

use crate::{
    auth::{AuthUser, TemplateEditorUser, extract_client_ip},
    error::{ApiError, ApiResult},
    models::{
        TemplateResponse, UpsertTemplateRequest, json_to_opt_string_map, json_to_string_map,
    },
    routes::audit::record_audit_event,
    state::AppState,
};

#[derive(FromRow)]
struct TemplateRow {
    id: String,
    name: String,
    description: String,
    protocol: String,
    parameters: Value,
    attributes: Value,
    created_by: Option<String>,
    updated_by: Option<String>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

impl From<TemplateRow> for TemplateResponse {
    fn from(r: TemplateRow) -> Self {
        Self {
            id: r.id,
            name: r.name,
            description: r.description,
            protocol: r.protocol,
            parameters: json_to_string_map(r.parameters),
            attributes: json_to_opt_string_map(r.attributes),
            created_by: r.created_by,
            updated_by: r.updated_by,
            created_at: r.created_at.timestamp_millis(),
            updated_at: r.updated_at.timestamp_millis(),
        }
    }
}

/// GET /custom-api/templates
pub async fn list_templates(
    State(state): State<AppState>,
    AuthUser(_user): AuthUser,
) -> ApiResult<Json<Vec<TemplateResponse>>> {
    let rows: Vec<TemplateRow> = sqlx::query_as(
        r#"
        SELECT id, name, description, protocol, parameters, attributes,
               created_by, updated_by, created_at, updated_at
        FROM guac_ui_templates
        ORDER BY updated_at DESC
        "#,
    )
    .fetch_all(&state.db)
    .await?;

    Ok(Json(rows.into_iter().map(Into::into).collect()))
}

/// GET /custom-api/templates/{id}
pub async fn get_template(
    State(state): State<AppState>,
    AuthUser(_user): AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<TemplateResponse>> {
    let row: Option<TemplateRow> = sqlx::query_as(
        r#"
        SELECT id, name, description, protocol, parameters, attributes,
               created_by, updated_by, created_at, updated_at
        FROM guac_ui_templates
        WHERE id = $1
        "#,
    )
    .bind(&id)
    .fetch_optional(&state.db)
    .await?;

    let row = row.ok_or_else(|| ApiError::NotFound(format!("Template '{id}' not found.")))?;
    Ok(Json(row.into()))
}

/// POST /custom-api/templates
pub async fn create_template(
    State(state): State<AppState>,
    headers: HeaderMap,
    TemplateEditorUser(user): TemplateEditorUser,
    Json(payload): Json<UpsertTemplateRequest>,
) -> ApiResult<(StatusCode, Json<TemplateResponse>)> {
    let policy = state.get_security_policy().await?;
    payload.validate(&policy.allowed_protocols)?;

    let id = format!("tpl-{}", Uuid::new_v4());
    let params_json = serde_json::to_value(&payload.parameters).unwrap_or(Value::Object(Default::default()));
    let attrs_json = serde_json::to_value(&payload.attributes).unwrap_or(Value::Object(Default::default()));

    let row: TemplateRow = sqlx::query_as(
        r#"
        INSERT INTO guac_ui_templates (
            id, name, description, protocol, parameters, attributes, created_by, updated_by
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $7)
        RETURNING id, name, description, protocol, parameters, attributes,
                  created_by, updated_by, created_at, updated_at
        "#,
    )
    .bind(&id)
    .bind(payload.name.trim())
    .bind(payload.description.trim())
    .bind(payload.protocol.trim().to_lowercase())
    .bind(params_json)
    .bind(attrs_json)
    .bind(&user.username)
    .fetch_one(&state.db)
    .await?;

    let actor_ip = extract_client_ip(&headers);
    record_audit_event(
        &state,
        "TEMPLATE_CREATED",
        &user.username,
        &actor_ip,
        "template",
        &row.name,
        "Created connection template",
        json!({ "templateId": row.id, "protocol": row.protocol }),
    )
    .await;

    tracing::info!(user = %user.username, template_id = %row.id, name = %row.name, "Created connection template");
    Ok((StatusCode::CREATED, Json(row.into())))
}

/// PUT /custom-api/templates/{id}
pub async fn update_template(
    State(state): State<AppState>,
    headers: HeaderMap,
    TemplateEditorUser(user): TemplateEditorUser,
    Path(id): Path<String>,
    Json(payload): Json<UpsertTemplateRequest>,
) -> ApiResult<Json<TemplateResponse>> {
    let policy = state.get_security_policy().await?;
    payload.validate(&policy.allowed_protocols)?;

    let params_json = serde_json::to_value(&payload.parameters).unwrap_or(Value::Object(Default::default()));
    let attrs_json = serde_json::to_value(&payload.attributes).unwrap_or(Value::Object(Default::default()));

    let row: Option<TemplateRow> = sqlx::query_as(
        r#"
        UPDATE guac_ui_templates
        SET name        = $2,
            description = $3,
            protocol    = $4,
            parameters  = $5,
            attributes  = $6,
            updated_by  = $7,
            updated_at  = NOW()
        WHERE id = $1
        RETURNING id, name, description, protocol, parameters, attributes,
                  created_by, updated_by, created_at, updated_at
        "#,
    )
    .bind(&id)
    .bind(payload.name.trim())
    .bind(payload.description.trim())
    .bind(payload.protocol.trim().to_lowercase())
    .bind(params_json)
    .bind(attrs_json)
    .bind(&user.username)
    .fetch_optional(&state.db)
    .await?;

    let row = row.ok_or_else(|| ApiError::NotFound(format!("Template '{id}' not found.")))?;
    let actor_ip = extract_client_ip(&headers);
    record_audit_event(
        &state,
        "TEMPLATE_UPDATED",
        &user.username,
        &actor_ip,
        "template",
        &row.name,
        "Updated connection template",
        json!({ "templateId": row.id, "protocol": row.protocol }),
    )
    .await;

    Ok(Json(row.into()))
}

/// DELETE /custom-api/templates/{id}
pub async fn delete_template(
    State(state): State<AppState>,
    headers: HeaderMap,
    TemplateEditorUser(user): TemplateEditorUser,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    let result = sqlx::query("DELETE FROM guac_ui_templates WHERE id = $1")
        .bind(&id)
        .execute(&state.db)
        .await?;

    if result.rows_affected() == 0 {
        return Err(ApiError::NotFound(format!("Template '{id}' not found.")));
    }

    let actor_ip = extract_client_ip(&headers);
    record_audit_event(
        &state,
        "TEMPLATE_DELETED",
        &user.username,
        &actor_ip,
        "template",
        &id,
        "Deleted connection template",
        json!({ "templateId": id }),
    )
    .await;

    tracing::info!(user = %user.username, template_id = %id, "Deleted connection template");
    Ok(StatusCode::NO_CONTENT)
}

/// POST /custom-api/templates/import (bulk create templates inside a single transaction)
pub async fn import_templates(
    State(state): State<AppState>,
    headers: HeaderMap,
    TemplateEditorUser(user): TemplateEditorUser,
    Json(items): Json<Vec<UpsertTemplateRequest>>,
) -> ApiResult<(StatusCode, Json<Vec<TemplateResponse>>)> {
    if items.is_empty() {
        return Err(ApiError::BadRequest(
            "Import payload must contain at least one template.".into(),
        ));
    }
    if items.len() > 200 {
        return Err(ApiError::BadRequest(
            "Cannot import more than 200 templates at once.".into(),
        ));
    }
    let policy = state.get_security_policy().await?;
    for item in &items {
        item.validate(&policy.allowed_protocols)?;
    }

    let mut tx = state.db.begin().await?;
    let mut created = Vec::with_capacity(items.len());

    for item in items {
        let id = format!("tpl-{}", Uuid::new_v4());
        let params_json = serde_json::to_value(&item.parameters).unwrap_or(Value::Object(Default::default()));
        let attrs_json = serde_json::to_value(&item.attributes).unwrap_or(Value::Object(Default::default()));

        let row: TemplateRow = sqlx::query_as(
            r#"
            INSERT INTO guac_ui_templates (
                id, name, description, protocol, parameters, attributes, created_by, updated_by
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $7)
            RETURNING id, name, description, protocol, parameters, attributes,
                      created_by, updated_by, created_at, updated_at
            "#,
        )
        .bind(&id)
        .bind(item.name.trim())
        .bind(item.description.trim())
        .bind(item.protocol.trim().to_lowercase())
        .bind(params_json)
        .bind(attrs_json)
        .bind(&user.username)
        .fetch_one(&mut *tx)
        .await?;

        created.push(row.into());
    }

    tx.commit().await?;
    let actor_ip = extract_client_ip(&headers);
    record_audit_event(
        &state,
        "TEMPLATE_IMPORTED",
        &user.username,
        &actor_ip,
        "template",
        &format!("{} template(s)", created.len()),
        "Bulk imported connection templates",
        json!({ "count": created.len() }),
    )
    .await;

    tracing::info!(user = %user.username, count = created.len(), "Imported connection templates");
    Ok((StatusCode::CREATED, Json(created)))
}
