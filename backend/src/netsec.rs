use std::net::{IpAddr, SocketAddr};

use tokio::net::lookup_host;
use url::Url;

/// Returns true if `ip` points to a loopback, link-local / cloud metadata,
/// unspecified, or multicast address (including IPv4-mapped IPv6 forms).
///
/// RFC1918 private LAN addresses (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16)
/// remain permitted so on-premises IdPs, Active Directory, and internal SIEM
/// collectors continue working without extra configuration.
pub fn is_blocked_outbound_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            v4.is_loopback()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_multicast()
                || v4.is_broadcast()
        }
        IpAddr::V6(v6) => {
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return is_blocked_outbound_ip(IpAddr::V4(mapped));
            }
            let seg0 = v6.segments()[0];
            let is_link_local = (seg0 & 0xffc0) == 0xfe80;
            v6.is_loopback() || v6.is_unspecified() || v6.is_multicast() || is_link_local
        }
    }
}

/// Returns true if `host` refers to loopback, cloud metadata services,
/// or internal Bastion control-plane / database services.
pub fn is_blocked_internal_host(host: &str) -> bool {
    let h = host
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_end_matches('.')
        .to_ascii_lowercase();

    if h.is_empty() {
        return true;
    }

    if h == "localhost"
        || h.ends_with(".localhost")
        || h == "metadata"
        || h == "metadata.google.internal"
        || h == "metadata.azure.internal"
    {
        return true;
    }

    // Block direct access to internal Bastion stack services.
    if matches!(
        h.as_str(),
        "guacamole" | "guacd" | "postgres" | "postgres-rw" | "postgres-ro" | "postgres-r" | "custom-api" | "ui"
    ) {
        return true;
    }

    if h.contains(".guacamole-bastion.svc") || h.ends_with(".guacamole-bastion") {
        return true;
    }

    if let Ok(ip) = h.parse::<IpAddr>() {
        return is_blocked_outbound_ip(ip);
    }

    false
}

/// Static SSRF validation without DNS resolution (suitable for config save handlers & unit tests).
pub fn validate_outbound_url_static(raw_url: &str, allow_unsafe: bool) -> Result<Url, String> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return Err("URL must not be empty.".into());
    }
    let parsed = Url::parse(trimmed).map_err(|_| "URL is not a valid URL.".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("URL must use http:// or https://.".into());
    }
    let Some(host) = parsed.host_str() else {
        return Err("URL is missing a hostname.".into());
    };
    if !allow_unsafe && is_blocked_internal_host(host) {
        return Err(format!(
            "Outbound requests to '{host}' are blocked by SSRF policy."
        ));
    }
    Ok(parsed)
}

/// Static SSRF validation for raw hostnames (e.g. LDAP / Syslog targets).
pub fn validate_outbound_hostname_static(host: &str, allow_unsafe: bool) -> Result<String, String> {
    let trimmed = host.trim();
    if trimmed.is_empty() || trimmed.len() > 255 || trimmed.chars().any(char::is_whitespace) {
        return Err("Host must be a valid hostname or IP address.".into());
    }
    if !allow_unsafe && is_blocked_internal_host(trimmed) {
        return Err(format!(
            "Outbound requests to '{trimmed}' are blocked by SSRF policy."
        ));
    }
    Ok(trimmed.to_string())
}

/// Full SSRF validation for outbound HTTP(S) URLs, resolving DNS and checking every IP.
pub async fn validate_outbound_url(raw_url: &str, allow_unsafe: bool) -> Result<Url, String> {
    let parsed = validate_outbound_url_static(raw_url, allow_unsafe)?;
    if allow_unsafe {
        return Ok(parsed);
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| "URL is missing a hostname.".to_string())?
        .trim_start_matches('[')
        .trim_end_matches(']');
    let port = parsed.port_or_known_default().unwrap_or(80);
    let _ = validate_outbound_host(host, port, false).await?;
    Ok(parsed)
}

/// Full SSRF validation for TCP/UDP/TLS hosts, resolving DNS and verifying every resolved IP.
pub async fn validate_outbound_host(
    host: &str,
    port: u16,
    allow_unsafe: bool,
) -> Result<SocketAddr, String> {
    let clean_host = validate_outbound_hostname_static(host, allow_unsafe)?;
    let lookup_target = clean_host
        .trim_start_matches('[')
        .trim_end_matches(']');

    let addrs: Vec<SocketAddr> = lookup_host((lookup_target, port))
        .await
        .map_err(|e| format!("DNS resolve failed for {lookup_target}:{port}: {e}"))?
        .collect();

    if addrs.is_empty() {
        return Err(format!("No IP address resolved for {lookup_target}:{port}"));
    }
    if !allow_unsafe {
        for addr in &addrs {
            if is_blocked_outbound_ip(addr.ip()) {
                return Err(format!(
                    "Outbound target '{lookup_target}' resolved to blocked IP '{}'.",
                    addr.ip()
                ));
            }
        }
    }
    Ok(addrs[0])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_loopback_metadata_and_internal_service_hosts() {
        for blocked in [
            "127.0.0.1",
            "127.0.1.5",
            "::1",
            "0.0.0.0",
            "169.254.169.254",
            "169.254.170.2",
            "::ffff:169.254.169.254",
            "::ffff:127.0.0.1",
            "fe80::1",
            "localhost",
            "sub.localhost",
            "metadata.google.internal",
            "metadata",
            "guacamole",
            "guacd",
            "postgres",
            "postgres-rw",
            "custom-api",
            "ui",
            "postgres-rw.guacamole-bastion.svc.cluster.local",
        ] {
            assert!(
                is_blocked_internal_host(blocked),
                "expected '{blocked}' to be blocked"
            );
        }
    }

    #[test]
    fn allows_public_and_corporate_rfc1918_targets() {
        for allowed in [
            "https://siem.example.com/ingest",
            "https://10.20.30.40:8443/hook",
            "http://172.20.1.5:514/api",
            "https://192.168.10.25/realms/corp",
            "https://login.microsoftonline.com/common",
        ] {
            assert!(
                validate_outbound_url_static(allowed, false).is_ok(),
                "expected '{allowed}' to be allowed"
            );
        }
        assert!(validate_outbound_url_static("http://169.254.169.254/latest/meta-data/", false).is_err());
        assert!(validate_outbound_url_static("http://169.254.169.254/latest/meta-data/", true).is_ok());
        assert!(validate_outbound_url_static("file:///etc/passwd", false).is_err());
        assert!(validate_outbound_url_static("http://guacamole:8080/guacamole", false).is_err());
    }
}
