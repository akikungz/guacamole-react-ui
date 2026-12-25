use std::{fs, sync::Arc, time::Duration};

use rustls::{ClientConfig, RootCertStore};
use rustls_pki_types::CertificateDer;

use crate::config::Config;

const MAX_CA_PEM_BYTES: usize = 256 * 1024;

/// Validate an optional PEM CA bundle provided via Admin UI forms.
/// Empty/whitespace-only values are accepted.
pub fn validate_optional_ca_pem(raw: &str) -> Result<(), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    if trimmed.len() > MAX_CA_PEM_BYTES {
        return Err("Custom CA certificate PEM bundle must be 256 KiB or smaller.".into());
    }
    let certs = parse_pem_certificates(trimmed)?;
    if certs.is_empty() {
        return Err("Custom CA PEM must contain at least one CERTIFICATE block.".into());
    }
    Ok(())
}

/// Parse one or more X.509 `CERTIFICATE` blocks from a PEM string into DER certificates.
pub fn parse_pem_certificates(pem_str: &str) -> Result<Vec<CertificateDer<'static>>, String> {
    let blocks = pem::parse_many(pem_str.as_bytes())
        .map_err(|e| format!("Invalid PEM certificate data: {e}"))?;
    let mut certs = Vec::new();
    for block in blocks {
        if block.tag() == "CERTIFICATE" {
            let der = block.into_contents();
            if der.is_empty() {
                return Err("Encountered an empty CERTIFICATE PEM block.".into());
            }
            certs.push(CertificateDer::from(der));
        }
    }
    Ok(certs)
}

/// Load extra CA certificate DER blobs from `CUSTOM_CA_CERT_PATH` and an optional inline PEM string.
pub fn load_extra_ca_ders(cfg: &Config, inline_pem: Option<&str>) -> Result<Vec<Vec<u8>>, String> {
    let mut out = Vec::new();

    if let Some(path) = cfg.custom_ca_cert_path.as_deref() {
        let trimmed_path = path.trim();
        if !trimmed_path.is_empty() {
            let content = fs::read_to_string(trimmed_path)
                .map_err(|e| format!("Failed to read CUSTOM_CA_CERT_PATH '{trimmed_path}': {e}"))?;
            let certs = parse_pem_certificates(&content)
                .map_err(|e| format!("Invalid PEM in CUSTOM_CA_CERT_PATH '{trimmed_path}': {e}"))?;
            if certs.is_empty() {
                return Err(format!(
                    "CUSTOM_CA_CERT_PATH '{trimmed_path}' contains no CERTIFICATE blocks."
                ));
            }
            for c in certs {
                out.push(c.as_ref().to_vec());
            }
        }
    }

    if let Some(raw) = inline_pem {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            let certs = parse_pem_certificates(trimmed)?;
            if certs.is_empty() {
                return Err("Custom CA PEM must contain at least one CERTIFICATE block.".into());
            }
            for c in certs {
                out.push(c.as_ref().to_vec());
            }
        }
    }

    Ok(out)
}

/// Build a `rustls::ClientConfig` trusting WebPKI public roots, OS native roots (`/etc/ssl/certs`),
/// `CUSTOM_CA_CERT_PATH`, and an optional per-provider/per-sink inline PEM CA bundle.
pub fn build_rustls_client_config(
    cfg: &Config,
    inline_pem: Option<&str>,
) -> Result<Arc<ClientConfig>, String> {
    let mut root_store = RootCertStore::empty();
    root_store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());

    let native = rustls_native_certs::load_native_certs();
    if !native.errors.is_empty() {
        tracing::warn!(
            count = native.errors.len(),
            "Some OS native CA certificates could not be loaded"
        );
    }
    for cert in native.certs {
        let _ = root_store.add(cert);
    }

    for der in load_extra_ca_ders(cfg, inline_pem)? {
        root_store
            .add(CertificateDer::from(der))
            .map_err(|e| format!("Failed to add custom CA certificate to trust store: {e}"))?;
    }

    // Uses the existing `ring` crypto backend to avoid aws-lc-rs CMake/NASM build dependencies.
    #[allow(deprecated)]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let tls_cfg = ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|e| format!("Failed to initialize TLS protocol versions: {e}"))?
        .with_root_certificates(root_store)
        .with_no_client_auth();
    Ok(Arc::new(tls_cfg))
}

/// Build a `reqwest::Client` trusting WebPKI + OS native roots (via crate features),
/// `CUSTOM_CA_CERT_PATH`, and an optional inline PEM CA bundle.
pub fn build_reqwest_client(
    cfg: &Config,
    inline_pem: Option<&str>,
    timeout: Duration,
) -> Result<reqwest::Client, String> {
    let mut builder = reqwest::Client::builder().timeout(timeout);
    for der in load_extra_ca_ders(cfg, inline_pem)? {
        let cert = reqwest::Certificate::from_der(&der)
            .map_err(|e| format!("Invalid custom CA certificate DER: {e}"))?;
        builder = builder.add_root_certificate(cert);
    }
    builder
        .build()
        .map_err(|e| format!("Failed to build HTTP client with custom CA trust: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_and_parses_pem_certificates() {
        assert!(validate_optional_ca_pem("").is_ok());
        assert!(validate_optional_ca_pem("   \n ").is_ok());
        assert!(validate_optional_ca_pem("not a certificate").is_err());

        let sample_pem = pem::encode(&pem::Pem::new("CERTIFICATE", vec![0x30, 0x03, 0x02, 0x01, 0x05]));
        let parsed = parse_pem_certificates(&sample_pem).expect("should extract PEM DER block");
        assert_eq!(parsed.len(), 1);
        assert!(validate_optional_ca_pem(&sample_pem).is_ok());
    }

    #[test]
    fn builds_rustls_config_with_default_roots() {
        let cfg = Config::from_env();
        let tls = build_rustls_client_config(&cfg, None);
        assert!(tls.is_ok(), "rustls config should initialize cleanly");
    }
}
