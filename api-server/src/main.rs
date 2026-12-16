mod auth;
mod config;
mod error;
mod models;
mod routes;
mod state;

use std::time::Duration;

use axum::{
    Json, Router,
    extract::State,
    http::{HeaderName, HeaderValue, Method},
    routing::{delete, get, post},
};
use serde_json::{Value, json};
use sqlx::postgres::PgPoolOptions;
use tokio::net::TcpListener;
use tower_http::{
    cors::{Any, CorsLayer},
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

async fn health(State(state): State<AppState>) -> ApiResult<Json<Value>> {
    sqlx::query("SELECT 1").execute(&state.db).await?;
    Ok(Json(json!({
        "status": "ok",
        "service": "guacamole-custom-api",
        "database": "connected"
    })))
}

async fn capabilities(AuthUser(user): AuthUser) -> Json<Value> {
    Json(json!({
        "username": user.username,
        "dataSource": user.data_source,
        "isAdmin": user.is_admin,
        "canManageTemplates": user.can_manage_templates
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

    let cfg = Config::from_env();
    tracing::info!(
        host = %cfg.host,
        port = cfg.port,
        guacamole_url = %cfg.guacamole_url,
        "Starting guacamole-custom-api"
    );

    // Connect to PostgreSQL with retries (handles container startup ordering cleanly).
    let db = loop {
        match PgPoolOptions::new()
            .max_connections(10)
            .acquire_timeout(Duration::from_secs(5))
            .connect(&cfg.database_url)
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
    tracing::info!("PostgreSQL customization migrations applied");

    let cors = match &cfg.cors_origin {
        Some(origin) => {
            let val = HeaderValue::from_str(origin)?;
            CorsLayer::new()
                .allow_origin(val)
                .allow_methods([Method::GET, Method::POST, Method::PUT, Method::DELETE])
                .allow_headers([
                    HeaderName::from_static("content-type"),
                    HeaderName::from_static("guacamole-token"),
                ])
        }
        None => CorsLayer::new()
            .allow_origin(Any)
            .allow_methods([Method::GET, Method::POST, Method::PUT, Method::DELETE])
            .allow_headers([
                HeaderName::from_static("content-type"),
                HeaderName::from_static("guacamole-token"),
            ]),
    };

    let state = AppState::new(db, cfg.clone());

    let api_routes = Router::new()
        .route("/health", get(health))
        .route("/me/capabilities", get(capabilities))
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
        .route(
            "/audit/events",
            get(routes::audit::list_audit_events).post(routes::audit::create_admin_audit_event),
        )
        .route("/audit/session-access", post(routes::audit::log_session_access));

    let app = Router::new()
        .nest("/custom-api", api_routes)
        .layer(RequestBodyLimitLayer::new(2 * 1024 * 1024)) // 2 MiB max payload (logos & thumbnails)
        .layer(cors)
        .layer(TraceLayer::new_for_http())
        .with_state(state);

    let addr = format!("{}:{}", cfg.host, cfg.port);
    let listener = TcpListener::bind(&addr).await?;
    tracing::info!("Listening on http://{addr}/custom-api");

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
