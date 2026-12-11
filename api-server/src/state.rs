use std::{
    collections::HashMap,
    sync::Arc,
    time::Instant,
};

use reqwest::Client;
use sqlx::PgPool;
use tokio::sync::RwLock;

use crate::{auth::AuthenticatedUser, config::Config};

#[derive(Clone)]
pub struct CachedAuth {
    pub user: AuthenticatedUser,
    pub expires_at: Instant,
}

#[derive(Clone)]
pub struct AppState {
    pub db: PgPool,
    pub http: Client,
    pub config: Arc<Config>,
    pub auth_cache: Arc<RwLock<HashMap<String, CachedAuth>>>,
}

impl AppState {
    pub fn new(db: PgPool, config: Config) -> Self {
        let http = Client::builder()
            .timeout(std::time::Duration::from_secs(10))
            .build()
            .expect("failed to build reqwest client");
        Self {
            db,
            http,
            config: Arc::new(config),
            auth_cache: Arc::new(RwLock::new(HashMap::new())),
        }
    }
}
