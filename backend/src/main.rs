mod auth;
mod cluster;
mod config;
mod elector;
mod error;
mod metrics;
mod models;
mod netsec;
mod ratelimit;
mod rbac;
mod routes;
mod state;
mod tls;

use std::time::Duration;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State},
    http::{HeaderName, HeaderValue, Method},
    routing::{any, delete, get, post},
};
use serde_json::{Value, json};
use sqlx::postgres::PgPoolOptions;
use tokio::net::TcpListener;
use tower_http::{
    cors::CorsLayer,
    limit::RequestBodyLimitLayer,
    trace::TraceLayer,
};
use tracing_subscriber::{layer::SubscriberExt, util::SubscriberInitExt};

use crate::{
    auth::AuthUser,
    config::Config,
    error::ApiResult,
    state::AppState,
};

async fn livez() -> Json<Value> {
    Json(json!({
        "status": "ok",
        "service": "guacamole-custom-api"
    }))
}

async fn health(State(state): State<AppState>) -> ApiResult<Json<Value>> {
    sqlx::query("SELECT 1").execute(&state.db).await?;
    Ok(Json(json!({
        "status": "ok",
        "service": "guacamole-custom-api",
        "database": "connected"
    })))
}

async fn capabilities(State(state): State<AppState>, AuthUser(user): AuthUser) -> Json<Value> {
    Json(json!({
        "username": user.username,
        "dataSource": user.data_source,
        "isAdmin": user.is_admin,
        "isAuditor": user.is_auditor,
        "isSocOperator": user.is_soc_operator,
        "canManageTemplates": user.can_manage_templates,
        "isAnonymous": user.is_anonymous,
        "groups": user.groups,
        "roles": user.roles,
        "permissions": user.permissions,
        "vaultKeyExplicit": if user.is_admin { Some(state.config.vault_key_explicit) } else { None }
    }))
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    tracing_subscriber::registry()
        .with(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "guacamole_custom_api=info,tower_http=info".into()),
        )
        .with(tracing_subscriber::fmt::layer())
        .init();

    if std::env::args().nth(1).as_deref() == Some("leader-elector") {
        return elector::run_leader_elector().await;
    }

    let cfg = Config::from_env();
    tracing::info!(
        host = %cfg.host,
        port = cfg.port,
        guacamole_url = %cfg.guacamole_url,
        retention_days = cfg.audit_retention_days,
        "Starting guacamole-custom-api bastion gateway"
    );
    if !cfg.vault_key_explicit {
        tracing::warn!(
            "CREDENTIAL_VAULT_KEY is not set; falling back to a key derived from DATABASE_URL. \
             Set an explicit CREDENTIAL_VAULT_KEY in production so rotating POSTGRES_PASSWORD does not invalidate stored vault secrets."
        );
    }

    // Connect to PostgreSQL with retries (handles container startup ordering cleanly).
    let db = loop {
        match PgPoolOptions::new()
            .max_connections(cfg.db_max_connections)
            .acquire_timeout(Duration::from_secs(3))
            .idle_timeout(Duration::from_secs(30))
            .max_lifetime(Duration::from_secs(300))
            .test_before_acquire(true)
            .connect_with(cfg.pg_options.clone())
            .await
        {
            Ok(pool) => break pool,
            Err(err) => {
                tracing::warn!(error = %err, "Waiting for PostgreSQL...");
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
        }
    };

    // Apply embedded SQLx migrations automatically on startup.
    sqlx::migrate!("./migrations").run(&db).await?;
    tracing::info!("PostgreSQL customization & bastion hardening migrations applied");

    if std::env::args().nth(1).as_deref() == Some("reencrypt-vault") {
        routes::credentials::run_reencrypt_vault_cli(&db, &cfg).await?;
        return Ok(());
    }

    let state = AppState::new(db, cfg.clone());
    cluster::spawn_cluster_sync_task(state.clone());
    routes::audit::spawn_audit_retention_task(state.clone());
    routes::storage::spawn_recording_retention_task(state.clone());
    routes::identity::spawn_identity_autosync_task(state.clone());

    let api_routes = Router::new()
        .route("/livez", get(livez))
        .route("/health", get(health))
        .route("/metrics", get(metrics::prometheus_metrics))
        .route("/me/capabilities", get(capabilities))
        .route("/roles/permissions", get(routes::roles::list_permissions))
        .route(
            "/roles",
            get(routes::roles::list_roles).post(routes::roles::create_role),
        )
        .route(
            "/roles/{id}",
            axum::routing::put(routes::roles::update_role)
                .delete(routes::roles::delete_role),
        )
        .route(
            "/roles/{id}/assignments",
            axum::routing::put(routes::roles::update_role_assignments),
        )
        .route(
            "/roles/by-subject/{subject_type}/{subject_name}",
            get(routes::roles::get_subject_roles)
                .put(routes::roles::update_subject_roles),
        )
        .route("/auth/providers", get(routes::sso::list_public_auth_providers))
        .route("/auth/oidc/{id}/login", get(routes::sso::oidc_login_start))
        .route("/auth/oidc/{id}/callback", get(routes::sso::oidc_callback))
        .route("/auth/oidc/exchange", post(routes::sso::oidc_exchange_ticket))
        .route(
            "/auth/saml/{id}/metadata",
            get(routes::saml::saml_metadata),
        )
        .route("/auth/saml/{id}/login", get(routes::saml::saml_login_start))
        .route("/auth/saml/{id}/acs", post(routes::saml::saml_acs))
        .route(
            "/scim/tokens",
            get(routes::scim::list_scim_tokens).post(routes::scim::create_scim_token),
        )
        .route(
            "/scim/tokens/{id}",
            axum::routing::put(routes::scim::update_scim_token)
                .delete(routes::scim::delete_scim_token),
        )
        .route(
            "/scim/v2/ServiceProviderConfig",
            get(routes::scim::service_provider_config),
        )
        .route(
            "/scim/v2/ResourceTypes",
            get(routes::scim::resource_types),
        )
        .route("/scim/v2/Schemas", get(routes::scim::schemas))
        .route(
            "/scim/v2/Users",
            get(routes::scim::list_users).post(routes::scim::create_user),
        )
        .route(
            "/scim/v2/Users/{id}",
            get(routes::scim::get_user)
                .put(routes::scim::replace_user)
                .patch(routes::scim::patch_user)
                .delete(routes::scim::delete_user),
        )
        .route(
            "/scim/v2/Groups",
            get(routes::scim::list_groups).post(routes::scim::create_group),
        )
        .route(
            "/scim/v2/Groups/{id}",
            get(routes::scim::get_group)
                .put(routes::scim::replace_group)
                .patch(routes::scim::patch_group)
                .delete(routes::scim::delete_group),
        )
        .route(
            "/log-sinks",
            get(routes::log_sinks::list_log_sinks).post(routes::log_sinks::create_log_sink),
        )
        .route(
            "/log-sinks/{id}",
            axum::routing::put(routes::log_sinks::update_log_sink)
                .delete(routes::log_sinks::delete_log_sink),
        )
        .route(
            "/log-sinks/{id}/test",
            post(routes::log_sinks::test_log_sink),
        )
        .route(
            "/branding",
            get(routes::branding::get_branding)
                .put(routes::branding::update_branding)
                .delete(routes::branding::reset_branding),
        )
        .route(
            "/security-policy",
            get(routes::security::get_security_policy)
                .put(routes::security::update_security_policy)
                .delete(routes::security::reset_security_policy),
        )
        .route(
            "/templates",
            get(routes::templates::list_templates).post(routes::templates::create_template),
        )
        .route("/templates/import", post(routes::templates::import_templates))
        .route(
            "/templates/{id}",
            get(routes::templates::get_template)
                .put(routes::templates::update_template)
                .delete(routes::templates::delete_template),
        )
        .route(
            "/credentials",
            get(routes::credentials::list_credentials)
                .post(routes::credentials::create_credential),
        )
        .route(
            "/credentials/bindings",
            get(routes::credentials::list_credential_bindings),
        )
        .route(
            "/credentials/{id}",
            axum::routing::put(routes::credentials::update_credential)
                .delete(routes::credentials::delete_credential),
        )
        .route(
            "/preferences",
            get(routes::preferences::get_preferences)
                .put(routes::preferences::update_preferences),
        )
        .route(
            "/recent",
            get(routes::recents::list_recent).put(routes::recents::upsert_recent),
        )
        .route("/recent/{*key}", delete(routes::recents::delete_recent))
        .route(
            "/favorites",
            get(routes::favorites::list_favorites).put(routes::favorites::upsert_favorite),
        )
        .route("/favorites/{*key}", delete(routes::favorites::delete_favorite))
        .route("/audit/events", get(routes::audit::list_audit_events))
        .route("/audit/verify", get(routes::audit::verify_audit_chain))
        .route("/audit/export.csv", get(routes::audit::export_audit_csv))
        .route("/audit/session-access", post(routes::audit::log_session_access))
        .route(
            "/history/connections",
            get(routes::compliance::list_auditor_history),
        )
        .route(
            "/history/connections/{id}/logs/{name}",
            get(routes::compliance::stream_auditor_recording),
        )
        .route("/soc/sessions", get(routes::compliance::list_soc_sessions))
        .route(
            "/soc/sessions/{session_id}/terminate",
            post(routes::compliance::terminate_soc_session),
        )
        .route("/identity/status", get(routes::identity::get_identity_status))
        .route(
            "/identity/providers",
            get(routes::identity::list_providers).post(routes::identity::create_provider),
        )
        .route(
            "/identity/providers/{id}",
            axum::routing::put(routes::identity::update_provider)
                .delete(routes::identity::delete_provider),
        )
        .route(
            "/identity/providers/{id}/test",
            post(routes::identity::test_provider),
        )
        .route(
            "/identity/providers/{id}/sync",
            post(routes::identity::sync_provider),
        )
        .route(
            "/storage/recordings",
            get(routes::storage::get_recording_storage),
        )
        .route(
            "/storage/recordings/purge",
            post(routes::storage::purge_expired_recordings),
        )
        .route("/sessions/keepalive", post(routes::gateway::keepalive_session))
        // Keep 2 MiB payload cap scoped to custom-api endpoints (logos & thumbnails)
        .layer(RequestBodyLimitLayer::new(2 * 1024 * 1024));

    let mut app = Router::new()
        .nest("/custom-api", api_routes)
        .route("/api/{*path}", any(routes::gateway::proxy_guac_api))
        .route("/websocket-tunnel", get(routes::gateway::proxy_websocket_tunnel))
        .route("/tunnel", any(routes::gateway::proxy_http_tunnel))
        .layer(DefaultBodyLimit::disable())
        .layer(TraceLayer::new_for_http());

    // Strict CORS: only emit Access-Control-Allow-Origin when explicit CORS_ORIGIN allowlist is set.
    if let Some(origins_str) = &cfg.cors_origin {
        let origins: Vec<HeaderValue> = origins_str
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .filter_map(|s| HeaderValue::from_str(s).ok())
            .collect();
        if !origins.is_empty() {
            let cors = CorsLayer::new()
                .allow_origin(origins)
                .allow_methods([
                    Method::GET,
                    Method::POST,
                    Method::PUT,
                    Method::PATCH,
                    Method::DELETE,
                    Method::HEAD,
                ])
                .allow_headers([
                    HeaderName::from_static("content-type"),
                    HeaderName::from_static("guacamole-token"),
                    HeaderName::from_static("guacamole-tunnel-token"),
                    HeaderName::from_static("x-audit-reason"),
                    HeaderName::from_static("x-audit-reason-encoding"),
                ]);
            app = app.layer(cors);
        }
    }

    let app = app.with_state(state);

    let addr = format!("{}:{}", cfg.host, cfg.port);
    let listener = TcpListener::bind(&addr).await?;
    tracing::info!("Listening on http://{addr} (custom-api + bastion gateway)");

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await?;

    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            sig.recv().await;
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
    tracing::info!("Shutdown signal received, stopping server");
}
