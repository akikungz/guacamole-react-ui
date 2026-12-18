use std::{env, str::FromStr};

use sha2::{Digest, Sha256};
use sqlx::postgres::PgConnectOptions;

#[derive(Debug, Clone)]
pub struct Config {
    pub host: String,
    pub port: u16,
    pub pg_options: PgConnectOptions,
    /// Internal URL of the Apache Guacamole webapp used to validate Guacamole-Token headers
    /// and upstream proxied API / tunnel traffic.
    pub guacamole_url: String,
    /// How long verified Guacamole tokens stay cached in memory.
    pub auth_cache_ttl_secs: u64,
    /// Optional comma-separated CORS allowed origins (empty = same-origin / no permissive CORS).
    pub cors_origin: Option<String>,
    /// Optional SIEM HTTP webhook endpoint receiving signed audit event JSON payloads.
    pub audit_webhook_url: Option<String>,
    /// Optional SIEM UDP syslog destination (host:port) receiving RFC 5424 audit messages.
    pub audit_syslog_addr: Option<String>,
    /// Retention window in days for audit event pruning (minimum enforced: 90 days).
    pub audit_retention_days: u32,
    /// 256-bit key used to encrypt Shared Account secrets at rest with AES-256-GCM.
    pub vault_key: [u8; 32],
    /// Whether `CREDENTIAL_VAULT_KEY` was explicitly provided rather than derived from `DATABASE_URL`.
    pub vault_key_explicit: bool,
}

fn derive_vault_key(material: &str) -> [u8; 32] {
    let digest = Sha256::digest(material.as_bytes());
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest);
    out
}

fn build_pg_options(
    explicit_database_url: Option<&str>,
    pg_host: &str,
    pg_port: u16,
    pg_user: &str,
    pg_pass: &str,
    pg_db: &str,
) -> Result<PgConnectOptions, sqlx::Error> {
    if let Some(url) = explicit_database_url.map(str::trim).filter(|s| !s.is_empty()) {
        return PgConnectOptions::from_str(url);
    }

    Ok(PgConnectOptions::new()
        .host(pg_host)
        .port(pg_port)
        .username(pg_user)
        .password(pg_pass)
        .database(pg_db))
}

impl Config {
    pub fn from_env() -> Self {
        let host = env::var("HOST").unwrap_or_else(|_| "0.0.0.0".to_string());
        let port = env::var("PORT")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(3001);

        let explicit_db_url = env::var("DATABASE_URL")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let pg_user = env::var("POSTGRES_USER").unwrap_or_else(|_| "guacamole_user".into());
        let pg_pass = env::var("POSTGRES_PASSWORD").unwrap_or_else(|_| "guacamole_pass".into());
        let pg_host = env::var("POSTGRES_HOST").unwrap_or_else(|_| "postgres".into());
        let pg_port_str = env::var("POSTGRES_PORT").unwrap_or_else(|_| "5432".into());
        let pg_port = pg_port_str.parse::<u16>().unwrap_or(5432);
        let pg_db = env::var("POSTGRES_DB").unwrap_or_else(|_| "guacamole_db".into());

        let pg_options = build_pg_options(
            explicit_db_url.as_deref(),
            &pg_host,
            pg_port,
            &pg_user,
            &pg_pass,
            &pg_db,
        )
        .expect("Invalid DATABASE_URL configuration");

        let vault_db_material = explicit_db_url.unwrap_or_else(|| {
            format!("postgres://{pg_user}:{pg_pass}@{pg_host}:{pg_port_str}/{pg_db}")
        });
        let guacamole_url = env::var("GUACAMOLE_URL")
            .unwrap_or_else(|_| "http://guacamole:8080/guacamole".to_string())
            .trim_end_matches('/')
            .to_string();
        let auth_cache_ttl_secs = env::var("AUTH_CACHE_TTL_SECS")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(30);
        let cors_origin = env::var("CORS_ORIGIN")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let audit_webhook_url = env::var("AUDIT_WEBHOOK_URL")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let audit_syslog_addr = env::var("AUDIT_SYSLOG_ADDR")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let audit_retention_days = env::var("AUDIT_RETENTION_DAYS")
            .ok()
            .and_then(|v| v.parse::<u32>().ok())
            .unwrap_or(365)
            .max(90);
        let (vault_key, vault_key_explicit) = match env::var("CREDENTIAL_VAULT_KEY")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
        {
            Some(secret) => (
                derive_vault_key(&format!("guac-ui-vault-explicit-v1:{secret}")),
                true,
            ),
            None => (
                derive_vault_key(&format!("guac-ui-vault-db-v1:{vault_db_material}")),
                false,
            ),
        };

        Self {
            host,
            port,
            pg_options,
            guacamole_url,
            auth_cache_ttl_secs,
            cors_origin,
            audit_webhook_url,
            audit_syslog_addr,
            audit_retention_days,
            vault_key,
            vault_key_explicit,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::build_pg_options;

    #[test]
    fn builds_pg_options_safely_with_special_chars_in_password() {
        let opts = build_pg_options(
            None,
            "postgres",
            5432,
            "guacamole_user",
            "p@ss/w#rd?1:2%3",
            "guacamole_db",
        )
        .expect("should build PgConnectOptions without URL-parsing errors");

        assert_eq!(opts.get_host(), "postgres");
        assert_eq!(opts.get_port(), 5432);
        assert_eq!(opts.get_username(), "guacamole_user");
        assert_eq!(opts.get_database(), Some("guacamole_db"));
    }
}
