use std::env;

#[derive(Debug, Clone)]
pub struct Config {
    pub host: String,
    pub port: u16,
    pub database_url: String,
    /// Internal URL of the Apache Guacamole webapp used to validate Guacamole-Token headers.
    pub guacamole_url: String,
    /// How long verified Guacamole tokens stay cached in memory.
    pub auth_cache_ttl_secs: u64,
    /// Optional CORS allowed origin (empty = same-origin / permissive dev).
    pub cors_origin: Option<String>,
}

impl Config {
    pub fn from_env() -> Self {
        let host = env::var("HOST").unwrap_or_else(|_| "0.0.0.0".to_string());
        let port = env::var("PORT")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(3001);
        let database_url = env::var("DATABASE_URL").unwrap_or_else(|_| {
            let pg_user = env::var("POSTGRES_USER").unwrap_or_else(|_| "guacamole_user".into());
            let pg_pass = env::var("POSTGRES_PASSWORD").unwrap_or_else(|_| "guacamole_pass".into());
            let pg_host = env::var("POSTGRES_HOST").unwrap_or_else(|_| "postgres".into());
            let pg_port = env::var("POSTGRES_PORT").unwrap_or_else(|_| "5432".into());
            let pg_db = env::var("POSTGRES_DB").unwrap_or_else(|_| "guacamole_db".into());
            format!("postgres://{pg_user}:{pg_pass}@{pg_host}:{pg_port}/{pg_db}")
        });
        let guacamole_url = env::var("GUACAMOLE_URL")
            .unwrap_or_else(|_| "http://guacamole:8080/guacamole".to_string())
            .trim_end_matches('/')
            .to_string();
        let auth_cache_ttl_secs = env::var("AUTH_CACHE_TTL_SECS")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(30);
        let cors_origin = env::var("CORS_ORIGIN").ok().filter(|s| !s.trim().is_empty());

        Self {
            host,
            port,
            database_url,
            guacamole_url,
            auth_cache_ttl_secs,
            cors_origin,
        }
    }
}
