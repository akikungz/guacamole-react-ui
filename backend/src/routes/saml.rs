use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    io::Write as _,
    time::Duration,
};

use axum::{
    body::Bytes,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Redirect, Response},
};
use base64::{Engine as _, engine::general_purpose::STANDARD as B64_STD};
use chrono::{DateTime, Duration as ChronoDuration, Utc};
use flate2::{Compression, write::DeflateEncoder};
use ring::signature::{
    ECDSA_P256_SHA256_FIXED, ECDSA_P384_SHA384_FIXED, RSA_PKCS1_2048_8192_SHA1_FOR_LEGACY_USE_ONLY,
    RSA_PKCS1_2048_8192_SHA256, RSA_PKCS1_2048_8192_SHA384, RSA_PKCS1_2048_8192_SHA512,
    UnparsedPublicKey,
};
use roxmltree::{Document, Node, NodeId};
use serde::Deserialize;
use serde_json::{Value, json};
use sha1::Sha1;
use sha2::{Digest, Sha256, Sha384, Sha512};
use sqlx::FromRow;
use url::Url;
use uuid::Uuid;
use x509_parser::parse_x509_certificate;

use crate::{
    auth::extract_client_ip,
    error::ApiResult,
    netsec::validate_outbound_url,
    routes::{
        audit::record_audit_event,
        credentials::encrypt_secret,
        identity::{IdentityProviderConfig, ProviderTestResponse},
        sso::{
            jit_provision_user_and_groups, mint_guacamole_token_for_user, random_token_b64,
            sanitize_return_to, sso_error_redirect,
        },
    },
    state::AppState,
};

const MAX_SAML_RESPONSE_BYTES: usize = 512 * 1024;
const CLOCK_SKEW_SECS: i64 = 60;
const OID_RSA_ENCRYPTION: &str = "1.2.840.113549.1.1.1";
const OID_EC_PUBLIC_KEY: &str = "1.2.840.10045.2.1";
const XML_NS: &str = "http://www.w3.org/XML/1998/namespace";
const SAML_BINDING_REDIRECT: &str = "urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect";
const SAML_BINDING_POST: &str = "urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST";
const C14N_EXC: &str = "http://www.w3.org/2001/10/xml-exc-c14n#";
const C14N_EXC_COMMENTS: &str = "http://www.w3.org/2001/10/xml-exc-c14n#WithComments";
const C14N_INC: &str = "http://www.w3.org/TR/2001/REC-xml-c14n-20010315";
const C14N_INC_COMMENTS: &str = "http://www.w3.org/TR/2001/REC-xml-c14n-20010315#WithComments";
const ENVELOPED_TRANSFORM: &str = "http://www.w3.org/2000/09/xmldsig#enveloped-signature";

#[derive(Debug, Clone)]
pub struct ParsedIdpCert {
    pub alg_oid: String,
    pub public_key_bytes: Vec<u8>,
    pub subject: String,
    pub not_after: i64,
}

#[derive(Debug, Clone)]
pub struct IdpMetadata {
    pub entity_id: String,
    pub sso_url: String,
    pub certs: Vec<ParsedIdpCert>,
}

#[derive(Debug, Deserialize)]
pub struct SamlLoginQuery {
    pub from: Option<String>,
}

#[derive(FromRow)]
struct EnabledSamlProviderRow {
    id: String,
    name: String,
    config: Value,
}

/// Parse one or more X.509 certificates from PEM (`-----BEGIN CERTIFICATE-----`)
/// or raw Base64 DER text (such as `<ds:X509Certificate>` in SAML metadata).
pub fn parse_x509_certs_from_pem_or_b64(input: &str) -> Result<Vec<ParsedIdpCert>, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("X.509 certificate data is empty.".into());
    }

    let der_list: Vec<Vec<u8>> = if trimmed.contains("-----BEGIN") {
        let pems = pem::parse_many(trimmed)
            .map_err(|e| format!("Invalid PEM certificate block: {e}"))?;
        pems.into_iter()
            .filter(|p| p.tag().contains("CERTIFICATE"))
            .map(|p| p.into_contents())
            .collect()
    } else {
        let compact: String = trimmed.chars().filter(|c| !c.is_whitespace()).collect();
        let bytes = B64_STD
            .decode(compact)
            .map_err(|e| format!("Invalid Base64 X.509 certificate: {e}"))?;
        vec![bytes]
    };

    if der_list.is_empty() {
        return Err("No X.509 CERTIFICATE blocks found.".into());
    }

    let mut certs = Vec::with_capacity(der_list.len());
    for der in der_list {
        let (_, cert) = parse_x509_certificate(&der)
            .map_err(|e| format!("Failed to parse X.509 certificate: {e}"))?;
        let spki = cert.public_key();
        certs.push(ParsedIdpCert {
            alg_oid: spki.algorithm.algorithm.to_id_string(),
            // CRITICAL: `ring` expects the inner subjectPublicKey bytes (DER RSAPublicKey or raw EC point).
            public_key_bytes: spki.subject_public_key.data.to_vec(),
            subject: cert.subject().to_string(),
            not_after: cert.validity().not_after.timestamp(),
        });
    }
    Ok(certs)
}

/// Parse SAML 2.0 IdP Metadata XML (`<EntityDescriptor>`).
pub fn parse_idp_metadata_xml(xml: &str) -> Result<IdpMetadata, String> {
    let doc = Document::parse(xml).map_err(|e| format!("Invalid IdP metadata XML: {e}"))?;
    let entity_desc = doc
        .descendants()
        .find(|n| n.is_element() && n.tag_name().name() == "EntityDescriptor")
        .ok_or_else(|| "IdP metadata XML is missing <EntityDescriptor>.".to_string())?;

    let entity_id = entity_desc
        .attribute("entityID")
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "IdP metadata XML is missing entityID attribute.".to_string())?
        .to_string();

    let idp_desc = entity_desc
        .descendants()
        .find(|n| n.is_element() && n.tag_name().name() == "IDPSSODescriptor")
        .ok_or_else(|| "IdP metadata XML is missing <IDPSSODescriptor>.".to_string())?;

    let mut redirect_sso = None;
    let mut post_sso = None;
    for svc in idp_desc
        .children()
        .filter(|n| n.is_element() && n.tag_name().name() == "SingleSignOnService")
    {
        let binding = svc.attribute("Binding").unwrap_or("");
        let location = svc.attribute("Location").map(str::trim).unwrap_or("");
        if location.is_empty() {
            continue;
        }
        if binding == SAML_BINDING_REDIRECT && redirect_sso.is_none() {
            redirect_sso = Some(location.to_string());
        } else if binding == SAML_BINDING_POST && post_sso.is_none() {
            post_sso = Some(location.to_string());
        }
    }
    let sso_url = redirect_sso
        .or(post_sso)
        .ok_or_else(|| "IdP metadata XML has no HTTP-Redirect or HTTP-POST SingleSignOnService.".to_string())?;

    let mut certs = Vec::new();
    for kd in idp_desc
        .children()
        .filter(|n| n.is_element() && n.tag_name().name() == "KeyDescriptor")
    {
        let use_attr = kd.attribute("use").unwrap_or("").trim().to_ascii_lowercase();
        if !use_attr.is_empty() && use_attr != "signing" {
            continue;
        }
        for cert_node in kd
            .descendants()
            .filter(|n| n.is_element() && n.tag_name().name() == "X509Certificate")
        {
            if let Some(text) = cert_node.text()
                && let Ok(mut parsed) = parse_x509_certs_from_pem_or_b64(text) {
                    certs.append(&mut parsed);
                }
        }
    }

    if certs.is_empty() {
        return Err("IdP metadata XML does not contain any valid signing X.509 certificate.".into());
    }

    Ok(IdpMetadata {
        entity_id,
        sso_url,
        certs,
    })
}

fn xml_escape_text(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '\r' => out.push_str("&#xD;"),
            other => out.push(other),
        }
    }
    out
}

fn xml_escape_attr(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '"' => out.push_str("&quot;"),
            '\t' => out.push_str("&#x9;"),
            '\n' => out.push_str("&#xA;"),
            '\r' => out.push_str("&#xD;"),
            other => out.push(other),
        }
    }
    out
}

fn element_qname_and_prefix<'a>(node: Node<'a, 'a>) -> (&'a str, &'a str) {
    let src = node.document().input_text();
    let start = node.range().start;
    if let Some(slice) = src.get(start + 1..) {
        let end = slice
            .find(|c: char| c.is_ascii_whitespace() || c == '/' || c == '>')
            .unwrap_or(slice.len());
        let qname = &slice[..end];
        if let Some((prefix, _)) = qname.split_once(':') {
            return (qname, prefix);
        }
        return (qname, "");
    }
    (node.tag_name().name(), "")
}

/// Pure-Rust W3C Canonical XML 1.0 (Inclusive or Exclusive, without comments).
pub fn canonicalize_xml_node(
    node: Node<'_, '_>,
    exclusive: bool,
    inclusive_prefixes: &[String],
    exclude_node_id: Option<NodeId>,
) -> String {
    let mut ancestor_ns: BTreeMap<String, String> = BTreeMap::new();
    let mut ancestors: Vec<Node<'_, '_>> = node.ancestors().collect();
    ancestors.reverse();
    for anc in ancestors {
        if !anc.is_element() {
            continue;
        }
        for ns in anc.namespaces() {
            let prefix = ns.name().unwrap_or("");
            if prefix == "xml" {
                continue;
            }
            ancestor_ns.insert(prefix.to_string(), ns.uri().to_string());
        }
    }

    let rendered_ns: BTreeMap<String, String> = BTreeMap::new();
    let mut out = String::new();
    write_c14n_elem(
        node,
        &ancestor_ns,
        &rendered_ns,
        exclusive,
        inclusive_prefixes,
        exclude_node_id,
        &mut out,
    );
    out
}

fn write_c14n_elem(
    elem: Node<'_, '_>,
    parent_ns: &BTreeMap<String, String>,
    parent_rendered: &BTreeMap<String, String>,
    exclusive: bool,
    inclusive_prefixes: &[String],
    exclude_node_id: Option<NodeId>,
    out: &mut String,
) {
    if exclude_node_id == Some(elem.id()) {
        return;
    }

    let mut cur_ns = parent_ns.clone();
    for ns in elem.namespaces() {
        let prefix = ns.name().unwrap_or("");
        if prefix == "xml" {
            continue;
        }
        cur_ns.insert(prefix.to_string(), ns.uri().to_string());
    }

    let (qname, elem_prefix) = element_qname_and_prefix(elem);
    let mut attrs: Vec<(String, String, String, String)> = Vec::new(); // (ns_uri, local, qname, value)
    let mut utilized_prefixes: BTreeSet<String> = BTreeSet::new();
    if elem_prefix.is_empty() {
        if elem.tag_name().namespace().is_some() {
            utilized_prefixes.insert(String::new());
        }
    } else {
        utilized_prefixes.insert(elem_prefix.to_string());
    }

    for attr in elem.attributes() {
        let ns_uri = attr.namespace().unwrap_or("");
        let local = attr.name();
        let (attr_prefix, attr_qname) = if ns_uri.is_empty() {
            (None, local.to_string())
        } else if ns_uri == XML_NS {
            (Some("xml".to_string()), format!("xml:{local}"))
        } else {
            let p = cur_ns
                .iter()
                .find(|(k, v)| !k.is_empty() && v.as_str() == ns_uri)
                .map(|(k, _)| k.clone())
                .or_else(|| elem.lookup_prefix(ns_uri).map(str::to_string));
            let aq = match &p {
                Some(prefix) if !prefix.is_empty() => format!("{prefix}:{local}"),
                _ => local.to_string(),
            };
            (p, aq)
        };
        if let Some(p) = attr_prefix
            && p != "xml" {
                utilized_prefixes.insert(p);
            }
        attrs.push((ns_uri.to_string(), local.to_string(), attr_qname, attr.value().to_string()));
    }

    let mut next_rendered = parent_rendered.clone();
    let mut ns_to_emit: Vec<(String, String)> = Vec::new();

    if exclusive {
        let mut candidate_prefixes = utilized_prefixes;
        for ip in inclusive_prefixes {
            let p = if ip == "#default" { "" } else { ip.as_str() };
            if cur_ns.contains_key(p) {
                candidate_prefixes.insert(p.to_string());
            }
        }

        // If element is in no namespace, undeclare default namespace only if previously emitted non-empty.
        if elem.tag_name().namespace().is_none()
            && let Some(prev) = parent_rendered.get("")
                && !prev.is_empty() {
                    ns_to_emit.push((String::new(), String::new()));
                    next_rendered.insert(String::new(), String::new());
                }

        for p in candidate_prefixes {
            if let Some(uri) = cur_ns.get(&p) {
                let already_same = match parent_rendered.get(&p) {
                    Some(prev) => prev == uri,
                    None => p.is_empty() && uri.is_empty(),
                };
                if !already_same {
                    ns_to_emit.push((p.clone(), uri.clone()));
                    next_rendered.insert(p, uri.clone());
                }
            }
        }
    } else {
        for (p, uri) in &cur_ns {
            let already_same = match parent_rendered.get(p) {
                Some(prev) => prev == uri,
                None => p.is_empty() && uri.is_empty(),
            };
            if !already_same {
                ns_to_emit.push((p.clone(), uri.clone()));
                next_rendered.insert(p.clone(), uri.clone());
            }
        }
    }

    // Default namespace ("") sorts first, then lexicographically by prefix.
    ns_to_emit.sort_by(|a, b| a.0.cmp(&b.0));
    attrs.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));

    out.push('<');
    out.push_str(qname);
    for (p, uri) in ns_to_emit {
        if p.is_empty() {
            out.push_str(" xmlns=\"");
        } else {
            out.push_str(" xmlns:");
            out.push_str(&p);
            out.push_str("=\"");
        }
        out.push_str(&xml_escape_attr(&uri));
        out.push('"');
    }
    for (_, _, aq, val) in attrs {
        out.push(' ');
        out.push_str(&aq);
        out.push_str("=\"");
        out.push_str(&xml_escape_attr(&val));
        out.push('"');
    }
    out.push('>');

    for child in elem.children() {
        if exclude_node_id == Some(child.id()) {
            continue;
        }
        if child.is_element() {
            write_c14n_elem(
                child,
                &cur_ns,
                &next_rendered,
                exclusive,
                inclusive_prefixes,
                exclude_node_id,
                out,
            );
        } else if child.is_text() {
            if let Some(t) = child.text() {
                out.push_str(&xml_escape_text(t));
            }
        } else if child.is_pi()
            && let Some(pi) = child.pi() {
                out.push_str("<?");
                out.push_str(pi.target);
                if let Some(val) = pi.value {
                    out.push(' ');
                    out.push_str(val);
                }
                out.push_str("?>");
            }
    }

    out.push_str("</");
    out.push_str(qname);
    out.push('>');
}

fn parse_inclusive_prefixes(node: Node<'_, '_>) -> Vec<String> {
    node.children()
        .find(|n| n.is_element() && n.tag_name().name() == "InclusiveNamespaces")
        .and_then(|n| n.attribute("PrefixList"))
        .map(|list| {
            list.split_whitespace()
                .map(str::to_string)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default()
}

fn decode_b64_compact(raw: &str) -> Result<Vec<u8>, String> {
    let compact: String = raw.chars().filter(|c| !c.is_whitespace()).collect();
    B64_STD
        .decode(compact)
        .map_err(|e| format!("Invalid base64 value in XML signature: {e}"))
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn compute_digest(alg_uri: &str, data: &[u8]) -> Result<Vec<u8>, String> {
    match alg_uri {
        "http://www.w3.org/2001/04/xmlenc#sha256" => Ok(Sha256::digest(data).to_vec()),
        "http://www.w3.org/2001/04/xmldsig-more#sha384" => Ok(Sha384::digest(data).to_vec()),
        "http://www.w3.org/2001/04/xmlenc#sha512" => Ok(Sha512::digest(data).to_vec()),
        "http://www.w3.org/2000/09/xmldsig#sha1" => Ok(Sha1::digest(data).to_vec()),
        other => Err(format!("Unsupported XML digest algorithm: {other}")),
    }
}

fn verify_sig_bytes(
    alg_uri: &str,
    signed_info_c14n: &[u8],
    sig_bytes: &[u8],
    certs: &[ParsedIdpCert],
    allow_legacy_sha1: bool,
) -> Result<(), String> {
    for cert in certs {
        let verified = match alg_uri {
            "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256" if cert.alg_oid == OID_RSA_ENCRYPTION => {
                UnparsedPublicKey::new(&RSA_PKCS1_2048_8192_SHA256, &cert.public_key_bytes)
                    .verify(signed_info_c14n, sig_bytes)
                    .is_ok()
            }
            "http://www.w3.org/2001/04/xmldsig-more#rsa-sha384" if cert.alg_oid == OID_RSA_ENCRYPTION => {
                UnparsedPublicKey::new(&RSA_PKCS1_2048_8192_SHA384, &cert.public_key_bytes)
                    .verify(signed_info_c14n, sig_bytes)
                    .is_ok()
            }
            "http://www.w3.org/2001/04/xmldsig-more#rsa-sha512" if cert.alg_oid == OID_RSA_ENCRYPTION => {
                UnparsedPublicKey::new(&RSA_PKCS1_2048_8192_SHA512, &cert.public_key_bytes)
                    .verify(signed_info_c14n, sig_bytes)
                    .is_ok()
            }
            "http://www.w3.org/2000/09/xmldsig#rsa-sha1" if cert.alg_oid == OID_RSA_ENCRYPTION => {
                if !allow_legacy_sha1 {
                    return Err(
                        "Legacy RSA-SHA1 SAML signatures are disabled (set ALLOW_LEGACY_SAML_SHA1=true only if required by a legacy IdP)."
                            .into(),
                    );
                }
                UnparsedPublicKey::new(&RSA_PKCS1_2048_8192_SHA1_FOR_LEGACY_USE_ONLY, &cert.public_key_bytes)
                    .verify(signed_info_c14n, sig_bytes)
                    .is_ok()
            }
            "http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha256" if cert.alg_oid == OID_EC_PUBLIC_KEY => {
                UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, &cert.public_key_bytes)
                    .verify(signed_info_c14n, sig_bytes)
                    .is_ok()
            }
            "http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha384" if cert.alg_oid == OID_EC_PUBLIC_KEY => {
                UnparsedPublicKey::new(&ECDSA_P384_SHA384_FIXED, &cert.public_key_bytes)
                    .verify(signed_info_c14n, sig_bytes)
                    .is_ok()
            }
            _ => false,
        };
        if verified {
            return Ok(());
        }
    }
    Err("XML signature verification failed against configured IdP certificate(s).".into())
}

fn verify_single_signature_element(
    target_elem: Node<'_, '_>,
    sig_elem: Node<'_, '_>,
    certs: &[ParsedIdpCert],
    allow_legacy_sha1: bool,
) -> Result<(), String> {
    let target_id = target_elem
        .attribute("ID")
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Signed SAML element is missing an ID attribute.".to_string())?;

    let signed_info = sig_elem
        .children()
        .find(|n| n.is_element() && n.tag_name().name() == "SignedInfo")
        .ok_or_else(|| "XML Signature is missing <SignedInfo>.".to_string())?;

    let c14n_method = signed_info
        .children()
        .find(|n| n.is_element() && n.tag_name().name() == "CanonicalizationMethod")
        .ok_or_else(|| "XML Signature is missing <CanonicalizationMethod>.".to_string())?;
    let c14n_alg = c14n_method.attribute("Algorithm").unwrap_or("");
    let si_exclusive = match c14n_alg {
        C14N_EXC | C14N_EXC_COMMENTS => true,
        C14N_INC | C14N_INC_COMMENTS => false,
        other => return Err(format!("Unsupported CanonicalizationMethod: {other}")),
    };
    let si_prefixes = parse_inclusive_prefixes(c14n_method);

    let sig_method_alg = signed_info
        .children()
        .find(|n| n.is_element() && n.tag_name().name() == "SignatureMethod")
        .and_then(|n| n.attribute("Algorithm"))
        .ok_or_else(|| "XML Signature is missing <SignatureMethod>.".to_string())?;

    let refs: Vec<Node<'_, '_>> = signed_info
        .children()
        .filter(|n| n.is_element() && n.tag_name().name() == "Reference")
        .collect();
    if refs.len() != 1 {
        return Err("XML Signature must contain exactly one <Reference>.".into());
    }
    let reference = refs[0];
    let uri = reference.attribute("URI").unwrap_or("");
    let expected_uri = format!("#{target_id}");
    if uri != expected_uri {
        return Err(format!(
            "XML Signature Reference URI '{uri}' does not match parent ID '{expected_uri}'."
        ));
    }

    let mut ref_exclusive = true;
    let mut ref_prefixes: Vec<String> = Vec::new();
    let mut saw_enveloped = false;
    if let Some(transforms) = reference
        .children()
        .find(|n| n.is_element() && n.tag_name().name() == "Transforms")
    {
        for tr in transforms
            .children()
            .filter(|n| n.is_element() && n.tag_name().name() == "Transform")
        {
            match tr.attribute("Algorithm").unwrap_or("") {
                ENVELOPED_TRANSFORM => saw_enveloped = true,
                C14N_EXC | C14N_EXC_COMMENTS => {
                    ref_exclusive = true;
                    ref_prefixes = parse_inclusive_prefixes(tr);
                }
                C14N_INC | C14N_INC_COMMENTS => {
                    ref_exclusive = false;
                    ref_prefixes = parse_inclusive_prefixes(tr);
                }
                other => return Err(format!("Unsupported XML Transform algorithm: {other}")),
            }
        }
    }
    let _ = saw_enveloped;
    let exclude_id = Some(sig_elem.id());
    let digest_alg = reference
        .children()
        .find(|n| n.is_element() && n.tag_name().name() == "DigestMethod")
        .and_then(|n| n.attribute("Algorithm"))
        .ok_or_else(|| "XML Signature is missing <DigestMethod>.".to_string())?;
    let expected_digest_b64 = reference
        .children()
        .find(|n| n.is_element() && n.tag_name().name() == "DigestValue")
        .and_then(|n| n.text())
        .ok_or_else(|| "XML Signature is missing <DigestValue>.".to_string())?;
    let expected_digest = decode_b64_compact(expected_digest_b64)?;

    let target_c14n = canonicalize_xml_node(target_elem, ref_exclusive, &ref_prefixes, exclude_id);
    let actual_digest = compute_digest(digest_alg, target_c14n.as_bytes())?;
    if !constant_time_eq(&actual_digest, &expected_digest) {
        return Err("XML Signature DigestValue mismatch (response may have been tampered).".into());
    }

    let sig_val_b64 = sig_elem
        .children()
        .find(|n| n.is_element() && n.tag_name().name() == "SignatureValue")
        .and_then(|n| n.text())
        .ok_or_else(|| "XML Signature is missing <SignatureValue>.".to_string())?;
    let sig_bytes = decode_b64_compact(sig_val_b64)?;

    let signed_info_c14n = canonicalize_xml_node(signed_info, si_exclusive, &si_prefixes, None);
    verify_sig_bytes(
        sig_method_alg,
        signed_info_c14n.as_bytes(),
        &sig_bytes,
        certs,
        allow_legacy_sha1,
    )
}

/// Strictly verify SAMLResponse signature against anti-XSW rules (legacy RSA-SHA1 disabled by default).
#[cfg(test)]
pub fn verify_saml_response_signature(xml: &str, certs: &[ParsedIdpCert]) -> Result<(), String> {
    verify_saml_response_signature_with_options(xml, certs, false)
}

/// Strictly verify SAMLResponse signature against anti-XSW rules:
/// - Rejects documents with >1 `<Assertion>` anywhere in the tree.
/// - Rejects duplicate `ID` attributes anywhere in the document.
/// - Accepts `<ds:Signature>` ONLY as a direct child of `<Response>` or its sole direct `<Assertion>`.
pub fn verify_saml_response_signature_with_options(
    xml: &str,
    certs: &[ParsedIdpCert],
    allow_legacy_sha1: bool,
) -> Result<(), String> {
    if certs.is_empty() {
        return Err("No IdP signing certificates configured.".into());
    }
    let doc = Document::parse(xml).map_err(|e| format!("Invalid SAMLResponse XML: {e}"))?;
    let response = doc.root_element();
    if response.tag_name().name() != "Response" {
        return Err("SAMLResponse root element must be <Response>.".into());
    }

    let mut assertion_count = 0usize;
    let mut seen_ids: HashSet<String> = HashSet::new();
    for elem in doc.descendants().filter(|n| n.is_element()) {
        if elem.tag_name().name() == "Assertion" {
            assertion_count += 1;
        }
        if let Some(id) = elem.attribute("ID") {
            let trimmed = id.trim();
            if !trimmed.is_empty() && !seen_ids.insert(trimmed.to_string()) {
                return Err(format!("Duplicate XML ID '{trimmed}' detected (possible XSW attack)."));
            }
        }
    }
    if assertion_count != 1 {
        return Err(format!(
            "SAMLResponse must contain exactly 1 <Assertion> (found {assertion_count})."
        ));
    }

    let assertion = response
        .children()
        .find(|n| n.is_element() && n.tag_name().name() == "Assertion")
        .ok_or_else(|| "SAML <Assertion> must be a direct child of <Response>.".to_string())?;

    let resp_sig = response
        .children()
        .find(|n| n.is_element() && n.tag_name().name() == "Signature");
    let assert_sig = assertion
        .children()
        .find(|n| n.is_element() && n.tag_name().name() == "Signature");

    if resp_sig.is_none() && assert_sig.is_none() {
        return Err("SAMLResponse contains no valid Signature on <Response> or <Assertion>.".into());
    }

    if let Some(sig) = resp_sig {
        verify_single_signature_element(response, sig, certs, allow_legacy_sha1)?;
    }
    if let Some(sig) = assert_sig {
        verify_single_signature_element(assertion, sig, certs, allow_legacy_sha1)?;
    }
    Ok(())
}

pub fn build_sp_metadata_xml(sp_entity_id: &str, acs_url: &str) -> String {
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\
<md:EntityDescriptor xmlns:md=\"urn:oasis:names:tc:SAML:2.0:metadata\" entityID=\"{}\">\
<md:SPSSODescriptor AuthnRequestsSigned=\"false\" WantAssertionsSigned=\"true\" protocolSupportEnumeration=\"urn:oasis:names:tc:SAML:2.0:protocol\">\
<md:NameIDFormat>urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified</md:NameIDFormat>\
<md:AssertionConsumerService Binding=\"urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST\" Location=\"{}\" index=\"0\" isDefault=\"true\"/>\
</md:SPSSODescriptor>\
</md:EntityDescriptor>",
        xml_escape_attr(sp_entity_id),
        xml_escape_attr(acs_url),
    )
}

fn derive_saml_urls(
    headers: &HeaderMap,
    provider_id: &str,
    cfg: &IdentityProviderConfig,
    public_base_url: Option<&str>,
) -> (String, String) {
    let base = if let Some(explicit) = public_base_url.map(str::trim).filter(|s| !s.is_empty()) {
        explicit.trim_end_matches('/').to_string()
    } else {
        let proto = headers
            .get("x-forwarded-proto")
            .and_then(|v| v.to_str().ok())
            .map(|s| s.split(',').next().unwrap_or("http").trim())
            .filter(|s| matches!(*s, "http" | "https"))
            .unwrap_or("http");
        let host = headers
            .get("x-forwarded-host")
            .or_else(|| headers.get("host"))
            .and_then(|v| v.to_str().ok())
            .map(|s| s.split(',').next().unwrap_or("localhost").trim())
            .unwrap_or("localhost");
        format!("{proto}://{host}")
    };
    let acs_url = if cfg.acs_url.trim().is_empty() {
        format!("{base}/custom-api/auth/saml/{provider_id}/acs")
    } else {
        cfg.acs_url.trim().to_string()
    };
    let sp_entity_id = if cfg.sp_entity_id.trim().is_empty() {
        format!("{base}/custom-api/auth/saml/{provider_id}/metadata")
    } else {
        cfg.sp_entity_id.trim().to_string()
    };
    (sp_entity_id, acs_url)
}

async fn resolve_idp_config(
    state: &AppState,
    cfg: &IdentityProviderConfig,
) -> Result<(String, String, Vec<ParsedIdpCert>), String> {
    if !cfg.idp_metadata_url.trim().is_empty() {
        let validated_url = validate_outbound_url(
            cfg.idp_metadata_url.trim(),
            state.config.allow_unsafe_outbound_urls,
        )
        .await?;
        let custom_client;
        let client = if cfg.ca_cert_pem.trim().is_empty() {
            &state.http
        } else {
            custom_client = crate::tls::build_reqwest_client(
                &state.config,
                Some(&cfg.ca_cert_pem),
                Duration::from_secs(10),
            )?;
            &custom_client
        };
        let resp = client
            .get(validated_url)
            .timeout(Duration::from_secs(10))
            .send()
            .await
            .map_err(|e| format!("Failed to fetch IdP metadata XML: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("IdP metadata URL returned HTTP {}.", resp.status()));
        }
        let xml = resp
            .text()
            .await
            .map_err(|e| format!("Failed to read IdP metadata body: {e}"))?;
        let meta = parse_idp_metadata_xml(&xml)?;
        let sso = if cfg.idp_sso_url.trim().is_empty() {
            meta.sso_url
        } else {
            cfg.idp_sso_url.trim().to_string()
        };
        let entity = if cfg.idp_entity_id.trim().is_empty() {
            meta.entity_id
        } else {
            cfg.idp_entity_id.trim().to_string()
        };
        let mut certs = meta.certs;
        if !cfg.idp_certificate_pem.trim().is_empty()
            && let Ok(mut extra) = parse_x509_certs_from_pem_or_b64(&cfg.idp_certificate_pem) {
                certs.append(&mut extra);
            }
        return Ok((entity, sso, certs));
    }

    let sso_url = cfg.idp_sso_url.trim();
    if sso_url.is_empty() {
        return Err("SAML IdP SSO URL (or Metadata XML URL) is required.".into());
    }
    let certs = parse_x509_certs_from_pem_or_b64(&cfg.idp_certificate_pem)?;
    Ok((cfg.idp_entity_id.trim().to_string(), sso_url.to_string(), certs))
}

/// Admin Test Helper invoked from `identity::test_provider`.
pub async fn test_saml_provider(
    state: &AppState,
    cfg: &IdentityProviderConfig,
) -> ApiResult<ProviderTestResponse> {
    match resolve_idp_config(state, cfg).await {
        Ok((entity_id, sso_url, certs)) => {
            let now = Utc::now().timestamp();
            let valid_certs = certs.iter().filter(|c| c.not_after > now).count();
            if valid_certs == 0 {
                return Ok(ProviderTestResponse {
                    ok: false,
                    message: "IdP signing certificate(s) have expired.".into(),
                    details: json!({ "entityId": entity_id, "ssoUrl": sso_url, "certCount": certs.len() }),
                });
            }
            Ok(ProviderTestResponse {
                ok: true,
                message: format!(
                    "SAML 2.0 configuration valid ({valid_certs} active signing cert(s), SSO endpoint ready)."
                ),
                details: json!({
                    "entityId": entity_id,
                    "ssoUrl": sso_url,
                    "certCount": certs.len(),
                    "validCerts": valid_certs,
                    "subjects": certs.iter().map(|c| c.subject.clone()).collect::<Vec<_>>(),
                }),
            })
        }
        Err(msg) => Ok(ProviderTestResponse {
            ok: false,
            message: msg,
            details: json!({}),
        }),
    }
}

/// GET /custom-api/auth/saml/{id}/metadata (public SP Metadata XML)
pub async fn saml_metadata(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Response {
    let row: Option<EnabledSamlProviderRow> = sqlx::query_as(
        r#"
        SELECT id, name, config
        FROM guac_ui_identity_providers
        WHERE id = $1 AND provider_type = 'saml'
        "#,
    )
    .bind(&id)
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten();

    let Some(row) = row else {
        return (StatusCode::NOT_FOUND, "SAML provider not found").into_response();
    };
    let cfg: IdentityProviderConfig = serde_json::from_value(row.config).unwrap_or_default();
    let (sp_entity_id, acs_url) = derive_saml_urls(
        &headers,
        &row.id,
        &cfg,
        state.config.public_base_url.as_deref(),
    );
    let xml = build_sp_metadata_xml(&sp_entity_id, &acs_url);
    (
        StatusCode::OK,
        [(header::CONTENT_TYPE, "application/samlmetadata+xml; charset=utf-8")],
        xml,
    )
        .into_response()
}

/// GET /custom-api/auth/saml/{id}/login (public — HTTP-Redirect AuthnRequest)
pub async fn saml_login_start(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(query): Query<SamlLoginQuery>,
) -> Redirect {
    let actor_ip = extract_client_ip(&headers);
    let rate_ip = if actor_ip.is_empty() { "unknown" } else { actor_ip.as_str() };
    if state
        .rate_limiter
        .check_rate(
            &format!("auth:{rate_ip}"),
            state.config.auth_rate_limit_per_min,
            Duration::from_secs(60),
        )
        .is_err()
    {
        return sso_error_redirect("Too many SSO login attempts. Please wait a moment and try again.");
    }
    let row: Option<EnabledSamlProviderRow> = sqlx::query_as(
        r#"
        SELECT id, name, config
        FROM guac_ui_identity_providers
        WHERE id = $1 AND enabled = TRUE AND provider_type = 'saml'
        "#,
    )
    .bind(&id)
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten();

    let Some(row) = row else {
        return sso_error_redirect("SAML provider not found or disabled.");
    };
    let cfg: IdentityProviderConfig = match serde_json::from_value(row.config) {
        Ok(c) => c,
        Err(_) => return sso_error_redirect("SAML provider configuration is invalid."),
    };
    let (_, sso_url, _) = match resolve_idp_config(&state, &cfg).await {
        Ok(res) => res,
        Err(msg) => return sso_error_redirect(&msg),
    };

    let (sp_entity_id, acs_url) = derive_saml_urls(
        &headers,
        &row.id,
        &cfg,
        state.config.public_base_url.as_deref(),
    );
    let request_id = format!("_guac_{}", Uuid::new_v4().simple());
    let issue_instant = Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    let return_to = sanitize_return_to(query.from.as_deref());
    let expires_at = Utc::now() + ChronoDuration::minutes(5);

    let _ = sqlx::query("DELETE FROM guac_ui_saml_requests WHERE expires_at < NOW()")
        .execute(&state.db)
        .await;
    if let Err(err) = sqlx::query(
        r#"
        INSERT INTO guac_ui_saml_requests (request_id, provider_id, return_to, expires_at)
        VALUES ($1, $2, $3, $4)
        "#,
    )
    .bind(&request_id)
    .bind(&row.id)
    .bind(&return_to)
    .bind(expires_at)
    .execute(&state.db)
    .await
    {
        tracing::error!(error = %err, "Failed to persist SAML AuthnRequest state");
        return sso_error_redirect("Unable to initiate SAML SSO login.");
    }

    let authn_request = format!(
        "<samlp:AuthnRequest xmlns:samlp=\"urn:oasis:names:tc:SAML:2.0:protocol\" xmlns:saml=\"urn:oasis:names:tc:SAML:2.0:assertion\" ID=\"{}\" Version=\"2.0\" IssueInstant=\"{}\" Destination=\"{}\" AssertionConsumerServiceURL=\"{}\" ProtocolBinding=\"urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST\"><saml:Issuer>{}</saml:Issuer></samlp:AuthnRequest>",
        xml_escape_attr(&request_id),
        issue_instant,
        xml_escape_attr(&sso_url),
        xml_escape_attr(&acs_url),
        xml_escape_text(&sp_entity_id),
    );

    let mut encoder = DeflateEncoder::new(Vec::new(), Compression::default());
    if encoder.write_all(authn_request.as_bytes()).is_err() {
        return sso_error_redirect("Failed to deflate SAML AuthnRequest.");
    }
    let deflated = match encoder.finish() {
        Ok(b) => b,
        Err(_) => return sso_error_redirect("Failed to finalize SAML AuthnRequest."),
    };
    let saml_req_b64 = B64_STD.encode(deflated);

    let mut redirect_url = match Url::parse(&sso_url) {
        Ok(u) => u,
        Err(_) => return sso_error_redirect("Invalid SAML IdP SSO URL."),
    };
    redirect_url
        .query_pairs_mut()
        .append_pair("SAMLRequest", &saml_req_b64)
        .append_pair("RelayState", &return_to);
    Redirect::to(redirect_url.as_str())
}

fn extract_saml_attributes(
    assertion: Node<'_, '_>,
    cfg: &IdentityProviderConfig,
) -> (Option<String>, Option<String>, Option<String>, Vec<String>) {
    let mut attrs: HashMap<String, Vec<String>> = HashMap::new();
    for attr_stmt in assertion
        .children()
        .filter(|n| n.is_element() && n.tag_name().name() == "AttributeStatement")
    {
        for attr in attr_stmt
            .children()
            .filter(|n| n.is_element() && n.tag_name().name() == "Attribute")
        {
            let name = attr.attribute("Name").unwrap_or("").trim();
            if name.is_empty() {
                continue;
            }
            let vals: Vec<String> = attr
                .children()
                .filter(|n| n.is_element() && n.tag_name().name() == "AttributeValue")
                .filter_map(|v| v.text().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string))
                .collect();
            if !vals.is_empty() {
                attrs.entry(name.to_string()).or_default().extend(vals);
            }
        }
    }

    let pick = |keys: &[&str]| -> Option<String> {
        for key in keys {
            let k = key.trim();
            if k.is_empty() {
                continue;
            }
            if let Some(vals) = attrs.get(k)
                && let Some(first) = vals.first() {
                    return Some(first.clone());
                }
        }
        None
    };

    let name_id = assertion
        .children()
        .find(|n| n.is_element() && n.tag_name().name() == "Subject")
        .and_then(|s| s.children().find(|n| n.is_element() && n.tag_name().name() == "NameID"))
        .and_then(|n| n.text())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let custom_user_attr = cfg.username_attribute.trim();
    let username = pick(&[
        custom_user_attr,
        "username",
        "uid",
        "preferred_username",
        "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name",
        "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress",
        "email",
        "mail",
    ])
    .or(name_id);

    let full_name = pick(&[
        "displayName",
        "name",
        "cn",
        "http://schemas.microsoft.com/identity/claims/displayname",
        "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name",
    ]);

    let email = pick(&[
        "email",
        "mail",
        "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress",
    ]);

    let custom_group_attr = cfg.groups_attribute.trim();
    let mut group_keys = Vec::new();
    if !custom_group_attr.is_empty() {
        group_keys.push(custom_group_attr);
    }
    group_keys.extend([
        "groups",
        "group",
        "memberOf",
        "http://schemas.microsoft.com/ws/2008/06/identity/claims/groups",
        "http://schemas.xmlsoap.org/claims/Group",
    ]);

    let mut groups: Vec<String> = Vec::new();
    for gk in group_keys {
        if let Some(vals) = attrs.get(gk) {
            for v in vals {
                let t = v.trim();
                if !t.is_empty() && t.len() <= 128 && !groups.iter().any(|g| g.eq_ignore_ascii_case(t)) {
                    groups.push(t.to_string());
                }
            }
            if !groups.is_empty() {
                break;
            }
        }
    }

    (username, full_name, email, groups)
}

/// POST /custom-api/auth/saml/{id}/acs (public Assertion Consumer Service)
pub async fn saml_acs(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Bytes,
) -> Redirect {
    let actor_ip = extract_client_ip(&headers);
    let rate_ip = if actor_ip.is_empty() { "unknown" } else { actor_ip.as_str() };
    if state
        .rate_limiter
        .check_rate(
            &format!("auth:{rate_ip}"),
            state.config.auth_rate_limit_per_min,
            Duration::from_secs(60),
        )
        .is_err()
    {
        return sso_error_redirect("Too many SSO login attempts. Please wait a moment and try again.");
    }
    if body.len() > MAX_SAML_RESPONSE_BYTES {
        return sso_error_redirect("SAMLResponse payload exceeds maximum allowed size.");
    }

    let mut saml_response_b64 = String::new();
    let mut relay_state = String::new();
    for (k, v) in form_urlencoded::parse(&body) {
        match k.as_ref() {
            "SAMLResponse" => saml_response_b64 = v.into_owned(),
            "RelayState" => relay_state = v.into_owned(),
            _ => {}
        }
    }
    if saml_response_b64.is_empty() {
        return sso_error_redirect("Missing SAMLResponse parameter.");
    }

    let xml_bytes = match decode_b64_compact(&saml_response_b64) {
        Ok(b) => b,
        Err(_) => return sso_error_redirect("Malformed Base64 SAMLResponse."),
    };
    let xml = match String::from_utf8(xml_bytes) {
        Ok(s) => s,
        Err(_) => return sso_error_redirect("SAMLResponse is not valid UTF-8."),
    };

    let row: Option<EnabledSamlProviderRow> = sqlx::query_as(
        r#"
        SELECT id, name, config
        FROM guac_ui_identity_providers
        WHERE id = $1 AND enabled = TRUE AND provider_type = 'saml'
        "#,
    )
    .bind(&id)
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten();

    let Some(row) = row else {
        return sso_error_redirect("SAML provider not found or disabled.");
    };
    let cfg: IdentityProviderConfig = match serde_json::from_value(row.config) {
        Ok(c) => c,
        Err(_) => return sso_error_redirect("SAML provider configuration is invalid."),
    };
    let (expected_idp_entity, _, certs) = match resolve_idp_config(&state, &cfg).await {
        Ok(res) => res,
        Err(msg) => return sso_error_redirect(&msg),
    };
    let (sp_entity_id, acs_url) = derive_saml_urls(
        &headers,
        &row.id,
        &cfg,
        state.config.public_base_url.as_deref(),
    );

    // 1. Validate XML signature first (strict anti-XSW checks; RSA-SHA1 off by default).
    if let Err(err) =
        verify_saml_response_signature_with_options(&xml, &certs, state.config.allow_legacy_saml_sha1)
    {
        tracing::warn!(provider = %row.name, error = %err, "SAML signature verification failed");
        record_audit_event(
            &state,
            "AUTH_LOGIN_FAILED",
            "unknown",
            &actor_ip,
            "auth",
            &row.name,
            &err,
            json!({ "provider": row.name, "authMethod": "saml" }),
        )
        .await;
        return sso_error_redirect(&err);
    }

    let doc = match Document::parse(&xml) {
        Ok(d) => d,
        Err(_) => return sso_error_redirect("Malformed SAMLResponse XML."),
    };
    let response = doc.root_element();

    // 2. Check StatusCode == Success
    let status_ok = response
        .children()
        .find(|n| n.is_element() && n.tag_name().name() == "Status")
        .and_then(|s| s.children().find(|n| n.is_element() && n.tag_name().name() == "StatusCode"))
        .and_then(|sc| sc.attribute("Value"))
        .is_some_and(|v| v.ends_with(":Success"));
    if !status_ok {
        return sso_error_redirect("SAML Identity Provider did not return a Success status.");
    }

    // 3. Consume InResponseTo (replay protection) when present, or require SP-initiated match.
    let in_response_to = response.attribute("InResponseTo").map(str::trim).unwrap_or("");
    let mut return_to = sanitize_return_to(Some(&relay_state));
    if !in_response_to.is_empty() {
        let consumed: Option<(String,)> = sqlx::query_as(
            r#"
            DELETE FROM guac_ui_saml_requests
            WHERE request_id = $1
              AND provider_id = $2
              AND expires_at > NOW()
            RETURNING return_to
            "#,
        )
        .bind(in_response_to)
        .bind(&row.id)
        .fetch_optional(&state.db)
        .await
        .ok()
        .flatten();
        match consumed {
            Some((stored_return,)) => return_to = stored_return,
            None => {
                return sso_error_redirect(
                    "SAML authentication request expired or was already used. Please try again.",
                );
            }
        }
    }

    // 4. Validate Destination if provided.
    if let Some(dest) = response.attribute("Destination").map(str::trim).filter(|s| !s.is_empty())
        && dest.trim_end_matches('/') != acs_url.trim_end_matches('/') {
            return sso_error_redirect("SAMLResponse Destination does not match ACS URL.");
        }

    let Some(assertion) = response
        .children()
        .find(|n| n.is_element() && n.tag_name().name() == "Assertion")
    else {
        return sso_error_redirect("SAMLResponse missing direct <Assertion>.");
    };

    // 5. Validate Issuer if configured.
    if !expected_idp_entity.is_empty() {
        let resp_issuer = response
            .children()
            .find(|n| n.is_element() && n.tag_name().name() == "Issuer")
            .and_then(|n| n.text())
            .map(str::trim);
        let assert_issuer = assertion
            .children()
            .find(|n| n.is_element() && n.tag_name().name() == "Issuer")
            .and_then(|n| n.text())
            .map(str::trim);
        let effective_issuer = assert_issuer.or(resp_issuer).unwrap_or("");
        if effective_issuer != expected_idp_entity {
            return sso_error_redirect("SAML Issuer does not match configured IdP Entity ID.");
        }
    }

    // 6. Validate Conditions (NotBefore, NotOnOrAfter ±60s, Audience).
    let mut not_on_or_after_ts: Option<i64> = None;
    if let Some(conditions) = assertion
        .children()
        .find(|n| n.is_element() && n.tag_name().name() == "Conditions")
    {
        let now = Utc::now().timestamp();
        if let Some(nb) = conditions.attribute("NotBefore")
            && let Ok(dt) = DateTime::parse_from_rfc3339(nb)
                && now + CLOCK_SKEW_SECS < dt.timestamp() {
                    return sso_error_redirect("SAML assertion is not yet valid.");
                }
        if let Some(noa) = conditions.attribute("NotOnOrAfter")
            && let Ok(dt) = DateTime::parse_from_rfc3339(noa) {
                not_on_or_after_ts = Some(dt.timestamp());
                if now - CLOCK_SKEW_SECS >= dt.timestamp() {
                    return sso_error_redirect("SAML assertion has expired.");
                }
            }
        let audiences: Vec<&str> = conditions
            .children()
            .filter(|n| n.is_element() && n.tag_name().name() == "AudienceRestriction")
            .flat_map(|ar| {
                ar.children()
                    .filter(|n| n.is_element() && n.tag_name().name() == "Audience")
                    .filter_map(|a| a.text().map(str::trim))
            })
            .collect();
        if !audiences.is_empty() && !audiences.iter().any(|a| *a == sp_entity_id) {
            return sso_error_redirect("SAML Audience does not match SP Entity ID.");
        }
    }

    // 6b. Persistent Assertion ID replay protection (blocks replayed SP- and IdP-initiated assertions).
    let assertion_id = assertion.attribute("ID").map(str::trim).unwrap_or("");
    if assertion_id.is_empty() {
        return sso_error_redirect("SAML Assertion is missing a required ID attribute.");
    }
    let now_utc = Utc::now();
    let min_exp = now_utc + ChronoDuration::minutes(15);
    let max_exp = now_utc + ChronoDuration::hours(24);
    let replay_expires_at = not_on_or_after_ts
        .and_then(|ts| DateTime::from_timestamp(ts, 0))
        .map(|dt| dt + ChronoDuration::seconds(CLOCK_SKEW_SECS))
        .map(|dt| dt.clamp(min_exp, max_exp))
        .unwrap_or(min_exp);
    let _ = sqlx::query("DELETE FROM guac_ui_saml_consumed_assertions WHERE expires_at < NOW()")
        .execute(&state.db)
        .await;
    state.metrics.inc_auth_attempt();
    let recorded_assertion: Option<(String,)> = sqlx::query_as(
        r#"
        INSERT INTO guac_ui_saml_consumed_assertions (assertion_id, provider_id, expires_at)
        VALUES ($1, $2, $3)
        ON CONFLICT (assertion_id) DO NOTHING
        RETURNING assertion_id
        "#,
    )
    .bind(assertion_id)
    .bind(&row.id)
    .bind(replay_expires_at)
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten();
    if recorded_assertion.is_none() {
        state.metrics.inc_auth_failure();
        record_audit_event(
            &state,
            "AUTH_LOGIN_FAILED",
            "unknown",
            &actor_ip,
            "auth",
            &row.name,
            "SAML assertion replay detected",
            json!({ "provider": row.name, "assertionId": assertion_id, "authMethod": "saml" }),
        )
        .await;
        return sso_error_redirect("SAML assertion has already been used (replay detected).");
    }

    // 7. Extract claims, JIT provision, mint Guacamole token & one-time handoff ticket.
    let (username, full_name, email, groups) = extract_saml_attributes(assertion, &cfg);
    let Some(username) = username else {
        return sso_error_redirect("SAML assertion did not provide a usable username or NameID.");
    };

    if let Err(err) = jit_provision_user_and_groups(
        &state,
        &row.id,
        cfg.reconcile_groups,
        &username,
        full_name.as_deref(),
        email.as_deref(),
        &groups,
    )
    .await
    {
        tracing::error!(error = %err, username = %username, "SAML JIT provisioning failed");
        return sso_error_redirect("Failed to provision user account from SAML.");
    }

    let auth_json = match mint_guacamole_token_for_user(&state, &username, &actor_ip).await {
        Ok(a) => a,
        Err(err) => return sso_error_redirect(&err.to_string()),
    };

    let serialized = match serde_json::to_string(&auth_json) {
        Ok(s) => s,
        Err(_) => return sso_error_redirect("Failed to serialize SAML session payload."),
    };
    let encrypted = match encrypt_secret(&state.config.vault_key, &serialized) {
        Ok(e) => e,
        Err(_) => return sso_error_redirect("Failed to protect SSO login ticket."),
    };

    let ticket = random_token_b64();
    let expires_at = Utc::now() + ChronoDuration::seconds(60);
    let _ = sqlx::query("DELETE FROM guac_ui_oidc_tickets WHERE expires_at < NOW()")
        .execute(&state.db)
        .await;
    if let Err(err) = sqlx::query(
        r#"
        INSERT INTO guac_ui_oidc_tickets (
            ticket, auth_payload_encrypted, username, provider_name, expires_at
        )
        VALUES ($1, $2, $3, $4, $5)
        "#,
    )
    .bind(&ticket)
    .bind(&encrypted)
    .bind(&username)
    .bind(&row.name)
    .bind(expires_at)
    .execute(&state.db)
    .await
    {
        tracing::error!(error = %err, "Failed to persist SAML handoff ticket");
        return sso_error_redirect("Failed to create SSO handoff ticket.");
    }

    let encoded_from: String = form_urlencoded::byte_serialize(return_to.as_bytes()).collect();
    Redirect::to(&format!("/login?sso_ticket={ticket}&from={encoded_from}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::{
        rand::SystemRandom,
        signature::{ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair, KeyPair},
    };

    fn der_len(len: usize) -> Vec<u8> {
        if len < 128 {
            vec![len as u8]
        } else if len < 256 {
            vec![0x81, len as u8]
        } else {
            vec![0x82, (len >> 8) as u8, (len & 0xff) as u8]
        }
    }

    fn der_tlv(tag: u8, content: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(1 + 3 + content.len());
        out.push(tag);
        out.extend_from_slice(&der_len(content.len()));
        out.extend_from_slice(content);
        out
    }

    fn der_seq(parts: &[Vec<u8>]) -> Vec<u8> {
        let mut body = Vec::new();
        for p in parts {
            body.extend_from_slice(p);
        }
        der_tlv(0x30, &body)
    }

    fn der_oid(bytes: &[u8]) -> Vec<u8> {
        der_tlv(0x06, bytes)
    }

    /// Build a valid minimal self-signed X.509 v3 ECDSA P-256 certificate in pure Rust for tests.
    fn make_test_ec_cert_and_key() -> (EcdsaKeyPair, String, ParsedIdpCert) {
        let rng = SystemRandom::new();
        let pkcs8 = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &rng)
            .expect("generate p256 key");
        let kp = EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, pkcs8.as_ref(), &rng)
            .expect("load p256 key");

        // OIDs: ecdsa-with-SHA256, id-ecPublicKey, prime256v1, commonName
        let sig_alg = der_seq(&[der_oid(&[0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02])]);
        let name = der_seq(&[der_tlv(
            0x31,
            &der_seq(&[
                der_oid(&[0x55, 0x04, 0x03]),
                der_tlv(0x0c, b"test-idp.example.com"),
            ]),
        )]);
        let validity = der_seq(&[
            der_tlv(0x17, b"240101000000Z"),
            der_tlv(0x17, b"350101000000Z"),
        ]);
        let spki_alg = der_seq(&[
            der_oid(&[0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01]),
            der_oid(&[0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07]),
        ]);
        let mut pub_bitstring = vec![0x00];
        pub_bitstring.extend_from_slice(kp.public_key().as_ref());
        let spki = der_seq(&[spki_alg, der_tlv(0x03, &pub_bitstring)]);

        let tbs = der_seq(&[
            der_tlv(0xa0, &der_tlv(0x02, &[0x02])), // v3
            der_tlv(0x02, &[0x01]),                 // serial 1
            sig_alg.clone(),
            name.clone(),
            validity,
            name,
            spki,
        ]);

        let sig = kp.sign(&rng, &tbs).expect("sign tbs");
        // Convert fixed r||s to DER SEQUENCE { INTEGER r, INTEGER s } for cert signature
        let r = sig.as_ref()[..32].to_vec();
        let s = sig.as_ref()[32..].to_vec();
        let enc_int = |bytes: &[u8]| {
            let trimmed = bytes.iter().position(|&b| b != 0).map_or(&bytes[bytes.len() - 1..], |i| &bytes[i..]);
            let mut v = Vec::new();
            if trimmed[0] & 0x80 != 0 {
                v.push(0);
            }
            v.extend_from_slice(trimmed);
            der_tlv(0x02, &v)
        };
        let sig_der = der_seq(&[enc_int(&r), enc_int(&s)]);
        let mut sig_bitstring = vec![0x00];
        sig_bitstring.extend_from_slice(&sig_der);

        let cert_der = der_seq(&[tbs, sig_alg, der_tlv(0x03, &sig_bitstring)]);
        let cert_b64 = B64_STD.encode(&cert_der);
        let parsed = parse_x509_certs_from_pem_or_b64(&cert_b64).expect("parse generated cert");
        (kp, cert_b64, parsed[0].clone())
    }

    fn sign_saml_element(xml_without_sig: &str, target_tag_close: &str, target_id: &str, kp: &EcdsaKeyPair) -> String {
        let doc = Document::parse(xml_without_sig).expect("parse unsigned xml");
        let target = doc
            .descendants()
            .find(|n| n.is_element() && n.attribute("ID") == Some(target_id))
            .expect("find target");
        let c14n_target = canonicalize_xml_node(target, true, &[], None);
        let digest = B64_STD.encode(Sha256::digest(c14n_target.as_bytes()));

        let signed_info = format!(
            "<ds:SignedInfo xmlns:ds=\"http://www.w3.org/2000/09/xmldsig#\">\
<ds:CanonicalizationMethod Algorithm=\"http://www.w3.org/2001/10/xml-exc-c14n#\"></ds:CanonicalizationMethod>\
<ds:SignatureMethod Algorithm=\"http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha256\"></ds:SignatureMethod>\
<ds:Reference URI=\"#{target_id}\">\
<ds:Transforms>\
<ds:Transform Algorithm=\"http://www.w3.org/2000/09/xmldsig#enveloped-signature\"></ds:Transform>\
<ds:Transform Algorithm=\"http://www.w3.org/2001/10/xml-exc-c14n#\"></ds:Transform>\
</ds:Transforms>\
<ds:DigestMethod Algorithm=\"http://www.w3.org/2001/04/xmlenc#sha256\"></ds:DigestMethod>\
<ds:DigestValue>{digest}</ds:DigestValue>\
</ds:Reference>\
</ds:SignedInfo>"
        );
        let rng = SystemRandom::new();
        let sig_val = B64_STD.encode(kp.sign(&rng, signed_info.as_bytes()).expect("sign xml").as_ref());
        let sig_block = format!(
            "<ds:Signature xmlns:ds=\"http://www.w3.org/2000/09/xmldsig#\">{signed_info}<ds:SignatureValue>{sig_val}</ds:SignatureValue></ds:Signature>"
        );
        let pos = xml_without_sig.rfind(target_tag_close).expect("close tag");
        format!("{}{sig_block}{}", &xml_without_sig[..pos], &xml_without_sig[pos..])
    }

    #[test]
    fn canonicalizes_exclusive_c14n_with_sorted_attrs_and_enveloped_exclusion() {
        let xml = r#"<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" z="2" a="1"><ds:Signature xmlns:ds="http://www.w3.org/2000/09/xmldsig#"><x/></ds:Signature><saml:Issuer>idp</saml:Issuer></saml:Assertion>"#;
        let doc = Document::parse(xml).unwrap();
        let assertion = doc.root_element();
        let sig = assertion
            .children()
            .find(|n| n.is_element() && n.tag_name().name() == "Signature")
            .unwrap();
        let c14n = canonicalize_xml_node(assertion, true, &[], Some(sig.id()));
        assert_eq!(
            c14n,
            r#"<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" a="1" z="2"><saml:Issuer>idp</saml:Issuer></saml:Assertion>"#
        );
    }

    #[test]
    fn parses_idp_metadata_and_builds_sp_metadata() {
        let (_, cert_b64, _) = make_test_ec_cert_and_key();
        let metadata_xml = format!(
            r#"<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" xmlns:ds="http://www.w3.org/2000/09/xmldsig#" entityID="https://idp.example.com/saml">
                <md:IDPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">
                    <md:KeyDescriptor use="signing"><ds:KeyInfo><ds:X509Data><ds:X509Certificate>{cert_b64}</ds:X509Certificate></ds:X509Data></ds:KeyInfo></md:KeyDescriptor>
                    <md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="https://idp.example.com/sso"/>
                </md:IDPSSODescriptor>
            </md:EntityDescriptor>"#
        );
        let meta = parse_idp_metadata_xml(&metadata_xml).expect("parse metadata");
        assert_eq!(meta.entity_id, "https://idp.example.com/saml");
        assert_eq!(meta.sso_url, "https://idp.example.com/sso");
        assert_eq!(meta.certs.len(), 1);

        let sp = build_sp_metadata_xml("https://bastion.example.com/sp", "https://bastion.example.com/acs");
        assert!(sp.contains("entityID=\"https://bastion.example.com/sp\""));
        assert!(sp.contains("Location=\"https://bastion.example.com/acs\""));
    }

    #[test]
    fn verifies_signed_saml_and_rejects_tampering_and_xsw() {
        let (kp, _, cert) = make_test_ec_cert_and_key();
        let unsigned = "<samlp:Response xmlns:samlp=\"urn:oasis:names:tc:SAML:2.0:protocol\" xmlns:saml=\"urn:oasis:names:tc:SAML:2.0:assertion\" ID=\"resp-1\" Version=\"2.0\"><saml:Issuer>https://idp.example.com</saml:Issuer><samlp:Status><samlp:StatusCode Value=\"urn:oasis:names:tc:SAML:2.0:status:Success\"></samlp:StatusCode></samlp:Status><saml:Assertion ID=\"assert-1\" Version=\"2.0\"><saml:Subject><saml:NameID>alice</saml:NameID></saml:Subject></saml:Assertion></samlp:Response>";

        // 1. Valid Assertion-signed response
        let assert_signed = sign_saml_element(unsigned, "</saml:Assertion>", "assert-1", &kp);
        verify_saml_response_signature(&assert_signed, std::slice::from_ref(&cert))
            .expect("valid assertion-signed SAML");

        // 2. Valid Response-signed response
        let resp_signed = sign_saml_element(unsigned, "</samlp:Response>", "resp-1", &kp);
        verify_saml_response_signature(&resp_signed, std::slice::from_ref(&cert))
            .expect("valid response-signed SAML");

        // 3. Tampered NameID must fail
        let tampered = assert_signed.replace(">alice<", ">admin<");
        assert!(verify_saml_response_signature(&tampered, std::slice::from_ref(&cert)).is_err());

        // 4. XSW dual-assertion injection must fail
        let xsw = assert_signed.replace(
            "</samlp:Response>",
            "<saml:Assertion ID=\"evil-2\"><saml:Subject><saml:NameID>admin</saml:NameID></saml:Subject></saml:Assertion></samlp:Response>",
        );
        assert!(verify_saml_response_signature(&xsw, &[cert]).is_err());

        // 5. Legacy RSA-SHA1 must be rejected when allow_legacy_sha1 == false
        let fake_rsa_cert = ParsedIdpCert {
            alg_oid: OID_RSA_ENCRYPTION.into(),
            public_key_bytes: vec![0u8; 32],
            subject: "CN=legacy".into(),
            not_after: i64::MAX,
        };
        let sha1_err = verify_sig_bytes(
            "http://www.w3.org/2000/09/xmldsig#rsa-sha1",
            b"data",
            b"sig",
            &[fake_rsa_cert],
            false,
        )
        .unwrap_err();
        assert!(sha1_err.contains("RSA-SHA1"));
    }
}
