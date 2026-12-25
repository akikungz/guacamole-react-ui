use std::{env, str::FromStr};

use sha2::{Digest, Sha256};
use sqlx::postgres::PgConnectOptions;

#[derive(Debug, Clone)]
pub struct Config {
    pub host: String,
    pub port: u16,
    pub pg_options: PgConnectOptions,
    /// Maximum number of connections in the PostgreSQL connection pool (default: 10, clamped 2..=100).
    pub db_max_connections: u32,
    /// Optional path to a PEM bundle containing internal/private root CA certificates.
    pub custom_ca_cert_path: Option<String>,
    /// Optional bearer token authorizing Prometheus scrapes on `/custom-api/metrics`.
    pub metrics_bearer_token: Option<String>,
    /// Internal URL of the Apache Guacamole webapp used to validate Guacamole-Token headers
    /// and upstream proxied API / tunnel traffic.
    pub guacamole_url: String,
    /// How long verified Guacamole tokens stay cached in memory.
    pub auth_cache_ttl_secs: u64,
    /// Per-IP rate limit (requests per minute) for authentication endpoints.
    pub auth_rate_limit_per_min: u32,
    /// Consecutive failed auth attempts per (IP, username) before temporary lockout.
    pub auth_lockout_threshold: u32,
    /// Lockout duration in seconds once the auth failure threshold is reached.
    pub auth_lockout_secs: u64,
    /// Per-IP rate limit (requests per minute) for SCIM 2.0 endpoints.
    pub scim_rate_limit_per_min: u32,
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
    /// Optional previous 256-bit key accepted for fallback decryption during zero-downtime rotation.
    pub vault_key_previous: Option<[u8; 32]>,
    /// Whether `CREDENTIAL_VAULT_KEY` was explicitly provided rather than derived from `DATABASE_URL`.
    pub vault_key_explicit: bool,
    /// Optional canonical external URL (e.g. `https://bastion.corp.local`) for OIDC/SAML callbacks.
    pub public_base_url: Option<String>,
    /// Allow legacy RSA-SHA1 XML signatures in SAML 2.0 responses (default: false).
    pub allow_legacy_saml_sha1: bool,
    /// Disable SSRF blocking on loopback/metadata/internal hostnames for outbound sinks/IdPs (default: false).
    pub allow_unsafe_outbound_urls: bool,
    /// Primary JDBC data source name storing connections & history (default: "postgresql").
    pub connection_data_source: String,
    /// Path where session recordings are mounted read-only for Auditor playback.
    pub recording_search_path: String,
    /// Guacamole user group names granted read-only Auditor role (audit log, history, recordings).
    pub auditor_groups: Vec<String>,
    /// Guacamole user group names granted SOC Operator role (active sessions + force terminate + audit/history).
    pub soc_operator_groups: Vec<String>,
}

fn parse_group_list(var_name: &str, default: &str) -> Vec<String> {
    env::var(var_name)
        .unwrap_or_else(|_| default.to_string())
        .split(',')
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect()
}

fn derive_vault_key(material: &str) -> [u8; 32] {
    Sha256::digest(material.as_bytes()).into()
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

        let db_max_connections = env::var("DB_MAX_CONNECTIONS")
            .ok()
            .and_then(|v| v.parse::<u32>().ok())
            .unwrap_or(10)
            .clamp(2, 100);
        let custom_ca_cert_path = env::var("CUSTOM_CA_CERT_PATH")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let metrics_bearer_token = env::var("METRICS_BEARER_TOKEN")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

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
        let auth_rate_limit_per_min = env::var("AUTH_RATE_LIMIT_PER_MIN")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(20);
        let auth_lockout_threshold = env::var("AUTH_LOCKOUT_THRESHOLD")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(5);
        let auth_lockout_secs = env::var("AUTH_LOCKOUT_SECS")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(300);
        let scim_rate_limit_per_min = env::var("SCIM_RATE_LIMIT_PER_MIN")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(120);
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
        let vault_key_previous = env::var("CREDENTIAL_VAULT_KEY_PREVIOUS")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .map(|secret| derive_vault_key(&format!("guac-ui-vault-explicit-v1:{secret}")));
        let public_base_url = env::var("PUBLIC_BASE_URL")
            .ok()
            .map(|s| s.trim().trim_end_matches('/').to_string())
            .filter(|s| s.starts_with("http://") || s.starts_with("https://"));
        let allow_legacy_saml_sha1 = env::var("ALLOW_LEGACY_SAML_SHA1")
            .ok()
            .is_some_and(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes"));
        let allow_unsafe_outbound_urls = env::var("ALLOW_UNSAFE_OUTBOUND_URLS")
            .ok()
            .is_some_and(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes"));

        let connection_data_source = env::var("CONNECTION_DATA_SOURCE")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "postgresql".to_string());
        let recording_search_path = env::var("RECORDING_SEARCH_PATH")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "/record".to_string());
        let auditor_groups = parse_group_list("AUDITOR_GROUPS", "bastion-auditors,auditors");
        let soc_operator_groups =
            parse_group_list("SOC_OPERATOR_GROUPS", "bastion-soc,soc-operators");

        Self {
            host,
            port,
            pg_options,
            db_max_connections,
            custom_ca_cert_path,
            metrics_bearer_token,
            guacamole_url,
            auth_cache_ttl_secs,
            auth_rate_limit_per_min,
            auth_lockout_threshold,
            auth_lockout_secs,
            scim_rate_limit_per_min,
            cors_origin,
            audit_webhook_url,
            audit_syslog_addr,
            audit_retention_days,
            vault_key,
            vault_key_previous,
            vault_key_explicit,
            public_base_url,
            allow_legacy_saml_sha1,
            allow_unsafe_outbound_urls,
            connection_data_source,
            recording_search_path,
            auditor_groups,
            soc_operator_groups,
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
