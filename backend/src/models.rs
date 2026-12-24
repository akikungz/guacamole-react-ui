use std::collections::HashMap;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::ApiError;

const MAX_LOGO_LEN: usize = 768 * 1024; // ~512 KB binary encoded as base64 data URI
const MAX_THUMBNAIL_LEN: usize = 256 * 1024;

pub const SUPPORTED_PROTOCOLS: &[&str] = &["ssh", "rdp", "vnc", "telnet", "kubernetes"];

pub fn default_allowed_protocols() -> Vec<String> {
    vec!["ssh".to_string(), "rdp".to_string()]
}

pub fn default_audit_retention_days() -> i16 {
    365
}

pub fn default_auditor_groups() -> Vec<String> {
    vec!["bastion-auditors".to_string(), "auditors".to_string()]
}

pub fn default_soc_operator_groups() -> Vec<String> {
    vec!["bastion-soc".to_string(), "soc-operators".to_string()]
}

pub fn normalize_allowed_protocols(input: &[String]) -> Result<Vec<String>, ApiError> {
    let mut out = Vec::new();
    for raw in input {
        let p = raw.trim().to_ascii_lowercase();
        if p.is_empty() {
            continue;
        }
        if !SUPPORTED_PROTOCOLS.contains(&p.as_str()) {
            return Err(ApiError::BadRequest(format!(
                "Unsupported protocol '{raw}'. Supported protocols: {}.",
                SUPPORTED_PROTOCOLS.join(", ")
            )));
        }
        if !out.contains(&p) {
            out.push(p);
        }
    }
    if out.is_empty() {
        return Err(ApiError::BadRequest(
            "At least one protocol must remain enabled.".into(),
        ));
    }
    Ok(out)
}

pub fn normalize_group_names(input: &[String]) -> Result<Vec<String>, ApiError> {
    let mut out = Vec::new();
    for raw in input {
        let g = raw.trim().to_ascii_lowercase();
        if g.is_empty() {
            continue;
        }
        if g.len() > 128 {
            return Err(ApiError::BadRequest(format!(
                "Group name '{g}' exceeds maximum length of 128 characters."
            )));
        }
        if !out.contains(&g) {
            out.push(g);
        }
    }
    if out.len() > 50 {
        return Err(ApiError::BadRequest(
            "A maximum of 50 group names may be configured per role.".into(),
        ));
    }
    Ok(out)
}

// ---- Branding ---------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrandingResponse {
    pub app_name: String,
    pub tagline: String,
    pub login_message: String,
    pub footer_text: String,
    pub logo_url: String,
    pub accent_color: String,
    pub theme_mode: String,
    pub surface_tint: String,
    pub updated_by: Option<String>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateBrandingRequest {
    pub app_name: String,
    pub tagline: String,
    #[serde(default)]
    pub login_message: String,
    #[serde(default)]
    pub footer_text: String,
    #[serde(default)]
    pub logo_url: String,
    pub accent_color: String,
    pub theme_mode: String,
    pub surface_tint: String,
}

impl UpdateBrandingRequest {
    pub fn validate(&self) -> Result<(), ApiError> {
        if self.app_name.trim().is_empty() || self.app_name.len() > 120 {
            return Err(ApiError::BadRequest(
                "appName must be between 1 and 120 characters.".into(),
            ));
        }
        if self.tagline.len() > 200 {
            return Err(ApiError::BadRequest(
                "tagline must be 200 characters or fewer.".into(),
            ));
        }
        if self.login_message.len() > 2000 {
            return Err(ApiError::BadRequest(
                "loginMessage must be 2000 characters or fewer.".into(),
            ));
        }
        if self.footer_text.len() > 500 {
            return Err(ApiError::BadRequest(
                "footerText must be 500 characters or fewer.".into(),
            ));
        }
        if !is_valid_hex_color(&self.accent_color) {
            return Err(ApiError::BadRequest(
                "accentColor must be a 6-digit hex color like #7fc24b.".into(),
            ));
        }
        if !matches!(self.theme_mode.as_str(), "dark" | "light" | "system") {
            return Err(ApiError::BadRequest(
                "themeMode must be 'dark', 'light', or 'system'.".into(),
            ));
        }
        if !matches!(self.surface_tint.as_str(), "tinted" | "neutral") {
            return Err(ApiError::BadRequest(
                "surfaceTint must be 'tinted' or 'neutral'.".into(),
            ));
        }
        if !self.logo_url.is_empty() {
            if self.logo_url.len() > MAX_LOGO_LEN {
                return Err(ApiError::BadRequest(
                    "logoUrl exceeds maximum allowed size (512 KB).".into(),
                ));
            }
            let lower = self.logo_url.to_lowercase();
            let valid_prefix = lower.starts_with("https://")
                || lower.starts_with("http://")
                || lower.starts_with('/')
                || lower.starts_with("data:image/png;")
                || lower.starts_with("data:image/jpeg;")
                || lower.starts_with("data:image/webp;")
                || lower.starts_with("data:image/svg+xml;");
            if !valid_prefix {
                return Err(ApiError::BadRequest(
                    "logoUrl must be an http(s) URL, root-relative path, or PNG/JPEG/WebP/SVG data URL."
                        .into(),
                ));
            }
        }
        Ok(())
    }
}

fn is_valid_hex_color(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 7 && bytes[0] == b'#' && bytes[1..].iter().all(|b| b.is_ascii_hexdigit())
}

// ---- Connection Templates ---------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateResponse {
    pub id: String,
    pub name: String,
    pub description: String,
    pub protocol: String,
    pub parameters: HashMap<String, String>,
    pub attributes: HashMap<String, Option<String>>,
    pub created_by: Option<String>,
    pub updated_by: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertTemplateRequest {
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub protocol: String,
    #[serde(default)]
    pub parameters: HashMap<String, String>,
    #[serde(default)]
    pub attributes: HashMap<String, Option<String>>,
}

impl UpsertTemplateRequest {
    pub fn validate(&self, allowed_protocols: &[String]) -> Result<(), ApiError> {
        if self.name.trim().is_empty() || self.name.len() > 160 {
            return Err(ApiError::BadRequest(
                "Template name must be between 1 and 160 characters.".into(),
            ));
        }
        if self.description.len() > 1000 {
            return Err(ApiError::BadRequest(
                "Template description must be 1000 characters or fewer.".into(),
            ));
        }
        let proto = self.protocol.trim().to_ascii_lowercase();
        if !allowed_protocols
            .iter()
            .any(|p| p.eq_ignore_ascii_case(&proto))
        {
            let allowed_label = allowed_protocols
                .iter()
                .map(|p| p.to_ascii_uppercase())
                .collect::<Vec<_>>()
                .join(", ");
            return Err(ApiError::BadRequest(format!(
                "Protocol '{proto}' is disabled by organization policy. Enabled protocols: {allowed_label}."
            )));
        }
        Ok(())
    }
}

// ---- User Preferences -------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreferencesPayload {
    pub language: String,
    pub timezone: String,
    pub show_recent_connections: bool,
    pub number_of_recent_connections: i16,
    pub touch_mode: String,
    pub input_method: String,
    pub osk_layout: String,
}

impl Default for PreferencesPayload {
    fn default() -> Self {
        Self {
            language: "en".into(),
            timezone: "UTC".into(),
            show_recent_connections: true,
            number_of_recent_connections: 6,
            touch_mode: "touchpad".into(),
            input_method: "none".into(),
            osk_layout: "en-us-qwerty".into(),
        }
    }
}

impl PreferencesPayload {
    pub fn validate(&self) -> Result<(), ApiError> {
        if self.language.is_empty() || self.language.len() > 16 {
            return Err(ApiError::BadRequest("Invalid language code.".into()));
        }
        if self.timezone.is_empty() || self.timezone.len() > 100 {
            return Err(ApiError::BadRequest("Invalid timezone.".into()));
        }
        if !(1..=20).contains(&self.number_of_recent_connections) {
            return Err(ApiError::BadRequest(
                "numberOfRecentConnections must be between 1 and 20.".into(),
            ));
        }
        if !matches!(self.touch_mode.as_str(), "touchpad" | "touchscreen") {
            return Err(ApiError::BadRequest(
                "touchMode must be 'touchpad' or 'touchscreen'.".into(),
            ));
        }
        if !matches!(self.input_method.as_str(), "none" | "osk" | "text") {
            return Err(ApiError::BadRequest(
                "inputMethod must be 'none', 'osk', or 'text'.".into(),
            ));
        }
        if self.osk_layout.is_empty() || self.osk_layout.len() > 32 {
            return Err(ApiError::BadRequest("Invalid oskLayout.".into()));
        }
        Ok(())
    }
}

// ---- Recent Connections -----------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientIdentifierDto {
    pub id: String,
    #[serde(rename = "type")]
    pub target_type: String,
    pub data_source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentConnectionDto {
    pub key: String,
    pub identifier: ClientIdentifierDto,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub protocol: Option<String>,
    pub last_used: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thumbnail: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertRecentRequest {
    pub identifier: ClientIdentifierDto,
    pub name: String,
    pub protocol: Option<String>,
    pub thumbnail: Option<String>,
}

impl UpsertRecentRequest {
    pub fn validate(&self) -> Result<(), ApiError> {
        if !matches!(self.identifier.target_type.as_str(), "c" | "g" | "a") {
            return Err(ApiError::BadRequest(
                "identifier.type must be 'c', 'g', or 'a'.".into(),
            ));
        }
        if self.identifier.id.trim().is_empty() || self.identifier.data_source.trim().is_empty() {
            return Err(ApiError::BadRequest(
                "identifier.id and identifier.dataSource are required.".into(),
            ));
        }
        if self.name.trim().is_empty() || self.name.len() > 255 {
            return Err(ApiError::BadRequest("name must be 1..255 characters.".into()));
        }
        if let Some(thumb) = &self.thumbnail {
            if thumb.len() > MAX_THUMBNAIL_LEN {
                return Err(ApiError::BadRequest("thumbnail exceeds 256 KB limit.".into()));
            }
        }
        Ok(())
    }
}

// ---- Security & Watermark Policy --------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SecurityPolicyResponse {
    pub watermark_enabled: bool,
    pub watermark_text: String,
    pub watermark_subtext: String,
    pub watermark_opacity: i16,
    pub watermark_density: String,
    pub watermark_angle: i16,
    pub watermark_font_size: String,
    pub show_recording_indicator: bool,
    pub enforce_recording: bool,
    pub idle_timeout_minutes: i16,
    pub require_access_reason: bool,
    pub recording_retention_days: i16,
    pub allowed_protocols: Vec<String>,
    pub audit_retention_days: i16,
    pub auditor_groups: Vec<String>,
    pub soc_operator_groups: Vec<String>,
    pub enforce_sso_for_non_admins: bool,
    pub updated_by: Option<String>,
    pub updated_at: DateTime<Utc>,
}

fn default_idle_timeout() -> i16 {
    30
}

fn default_recording_retention_days() -> i16 {
    90
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateSecurityPolicyRequest {
    pub watermark_enabled: bool,
    pub watermark_text: String,
    #[serde(default)]
    pub watermark_subtext: String,
    pub watermark_opacity: i16,
    pub watermark_density: String,
    pub watermark_angle: i16,
    pub watermark_font_size: String,
    pub show_recording_indicator: bool,
    #[serde(default = "default_idle_timeout")]
    pub idle_timeout_minutes: i16,
    #[serde(default)]
    pub require_access_reason: bool,
    #[serde(default = "default_recording_retention_days")]
    pub recording_retention_days: i16,
    #[serde(default = "default_allowed_protocols")]
    pub allowed_protocols: Vec<String>,
    #[serde(default = "default_audit_retention_days")]
    pub audit_retention_days: i16,
    #[serde(default = "default_auditor_groups")]
    pub auditor_groups: Vec<String>,
    #[serde(default = "default_soc_operator_groups")]
    pub soc_operator_groups: Vec<String>,
    #[serde(default)]
    pub enforce_sso_for_non_admins: bool,
}

impl UpdateSecurityPolicyRequest {
    pub fn validate(&self) -> Result<(), ApiError> {
        if self.watermark_text.trim().is_empty() || self.watermark_text.len() > 200 {
            return Err(ApiError::BadRequest(
                "watermarkText must be between 1 and 200 characters.".into(),
            ));
        }
        if self.watermark_subtext.len() > 120 {
            return Err(ApiError::BadRequest(
                "watermarkSubtext must be 120 characters or fewer.".into(),
            ));
        }
        if !(4..=45).contains(&self.watermark_opacity) {
            return Err(ApiError::BadRequest(
                "watermarkOpacity must be between 4 and 45.".into(),
            ));
        }
        if !matches!(self.watermark_density.as_str(), "sparse" | "medium" | "dense") {
            return Err(ApiError::BadRequest(
                "watermarkDensity must be 'sparse', 'medium', or 'dense'.".into(),
            ));
        }
        if !(-60..=60).contains(&self.watermark_angle) {
            return Err(ApiError::BadRequest(
                "watermarkAngle must be between -60 and 60.".into(),
            ));
        }
        if !matches!(self.watermark_font_size.as_str(), "sm" | "md" | "lg") {
            return Err(ApiError::BadRequest(
                "watermarkFontSize must be 'sm', 'md', or 'lg'.".into(),
            ));
        }
        if !(0..=480).contains(&self.idle_timeout_minutes) {
            return Err(ApiError::BadRequest(
                "idleTimeoutMinutes must be between 0 and 480.".into(),
            ));
        }
        if !(0..=3650).contains(&self.recording_retention_days) {
            return Err(ApiError::BadRequest(
                "recordingRetentionDays must be between 0 and 3650.".into(),
            ));
        }
        let _ = normalize_allowed_protocols(&self.allowed_protocols)?;
        if !(90..=3650).contains(&self.audit_retention_days) {
            return Err(ApiError::BadRequest(
                "auditRetentionDays must be between 90 and 3650.".into(),
            ));
        }
        let _ = normalize_group_names(&self.auditor_groups)?;
        let _ = normalize_group_names(&self.soc_operator_groups)?;
        Ok(())
    }
}

// ---- Favorite Connections ---------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FavoriteConnectionDto {
    pub key: String,
    pub identifier: ClientIdentifierDto,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub protocol: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertFavoriteRequest {
    pub identifier: ClientIdentifierDto,
    pub name: String,
    pub protocol: Option<String>,
}

impl UpsertFavoriteRequest {
    pub fn validate(&self) -> Result<(), ApiError> {
        if !matches!(self.identifier.target_type.as_str(), "c" | "g" | "a") {
            return Err(ApiError::BadRequest(
                "identifier.type must be 'c', 'g', or 'a'.".into(),
            ));
        }
        if self.identifier.id.trim().is_empty() || self.identifier.data_source.trim().is_empty() {
            return Err(ApiError::BadRequest(
                "identifier.id and identifier.dataSource are required.".into(),
            ));
        }
        if self.name.trim().is_empty() || self.name.len() > 255 {
            return Err(ApiError::BadRequest("name must be 1..255 characters.".into()));
        }
        Ok(())
    }
}

// ---- Governance & Session Audit Events --------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditEventDto {
    pub seq: i64,
    pub id: String,
    pub event_type: String,
    pub actor: String,
    pub actor_ip: String,
    pub target_type: String,
    pub target_name: String,
    pub reason: String,
    pub detail: Value,
    pub created_at: i64,
    pub prev_hash: String,
    pub event_hash: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditEventPageDto {
    pub items: Vec<AuditEventDto>,
    pub total: i64,
    pub limit: i64,
    pub offset: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditVerifyResponse {
    pub valid: bool,
    pub checked_count: usize,
    pub head_hash: Option<String>,
    pub broken_at_seq: Option<i64>,
    pub broken_event_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionAccessLogRequest {
    pub data_source: String,
    pub target_type: String,
    pub target_id: String,
    pub connection_name: String,
    pub protocol: Option<String>,
    pub ticket_id: Option<String>,
    pub reason: String,
}

impl SessionAccessLogRequest {
    pub fn validate(&self) -> Result<(), ApiError> {
        if self.data_source.trim().is_empty() || self.data_source.len() > 128 {
            return Err(ApiError::BadRequest("dataSource is required.".into()));
        }
        if !matches!(self.target_type.as_str(), "c" | "g" | "a") {
            return Err(ApiError::BadRequest(
                "targetType must be 'c', 'g', or 'a'.".into(),
            ));
        }
        if self.target_id.trim().is_empty() || self.target_id.len() > 128 {
            return Err(ApiError::BadRequest("targetId is required.".into()));
        }
        if self.connection_name.trim().is_empty() || self.connection_name.len() > 255 {
            return Err(ApiError::BadRequest("connectionName is required.".into()));
        }
        if self.reason.trim().is_empty() || self.reason.len() > 500 {
            return Err(ApiError::BadRequest(
                "Access reason must be between 1 and 500 characters.".into(),
            ));
        }
        if let Some(t) = &self.ticket_id {
            if t.len() > 80 {
                return Err(ApiError::BadRequest("ticketId must be 80 characters or fewer.".into()));
            }
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionAccessGrantResponse {
    pub event: AuditEventDto,
    pub grant_token: String,
    pub expires_at: i64,
}

// ---- Shared Accounts (Central Credential Vault) -----------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedCredentialDto {
    pub id: String,
    pub name: String,
    pub description: String,
    pub auth_type: String,
    pub username: String,
    pub domain: String,
    pub has_password: bool,
    pub has_private_key: bool,
    pub has_passphrase: bool,
    pub linked_connections: i64,
    pub visibility: String,
    pub allowed_users: Vec<String>,
    pub allowed_groups: Vec<String>,
    pub created_by: Option<String>,
    pub updated_by: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialBindingsResponse {
    pub bindings: HashMap<String, String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertCredentialRequest {
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub auth_type: String,
    pub username: String,
    #[serde(default)]
    pub domain: String,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub private_key: Option<String>,
    #[serde(default)]
    pub passphrase: Option<String>,
    #[serde(default)]
    pub clear_passphrase: bool,
    #[serde(default = "default_credential_visibility")]
    pub visibility: String,
    #[serde(default)]
    pub allowed_users: Vec<String>,
    #[serde(default)]
    pub allowed_groups: Vec<String>,
}

fn default_credential_visibility() -> String {
    "all".to_string()
}

impl UpsertCredentialRequest {
    pub fn normalized_auth_type(&self) -> String {
        self.auth_type.trim().to_ascii_lowercase()
    }

    pub fn normalized_visibility(&self) -> String {
        let v = self.visibility.trim().to_ascii_lowercase();
        if v == "restricted" {
            "restricted".to_string()
        } else {
            "all".to_string()
        }
    }

    pub fn normalized_allowed_users(&self) -> Vec<String> {
        let mut out: Vec<String> = self
            .allowed_users
            .iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty() && s.len() <= 128)
            .collect();
        out.sort_by_key(|a| a.to_ascii_lowercase());
        out.dedup_by(|a, b| a.eq_ignore_ascii_case(b));
        out.truncate(100);
        out
    }

    pub fn normalized_allowed_groups(&self) -> Vec<String> {
        let mut out: Vec<String> = self
            .allowed_groups
            .iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty() && s.len() <= 128)
            .collect();
        out.sort_by_key(|a| a.to_ascii_lowercase());
        out.dedup_by(|a, b| a.eq_ignore_ascii_case(b));
        out.truncate(100);
        out
    }

    pub fn validate(&self, is_create: bool) -> Result<(), ApiError> {
        let trimmed_name = self.name.trim();
        if trimmed_name.is_empty() || self.name.len() > 160 {
            return Err(ApiError::BadRequest(
                "Shared account name must be between 1 and 160 characters.".into(),
            ));
        }
        if self.description.len() > 1000 {
            return Err(ApiError::BadRequest(
                "Description must be 1000 characters or fewer.".into(),
            ));
        }
        let auth_type = self.normalized_auth_type();
        if !matches!(auth_type.as_str(), "password" | "ssh-key") {
            return Err(ApiError::BadRequest(
                "authType must be 'password' or 'ssh-key'.".into(),
            ));
        }
        let vis = self.visibility.trim().to_ascii_lowercase();
        if !vis.is_empty() && !matches!(vis.as_str(), "all" | "restricted") {
            return Err(ApiError::BadRequest(
                "visibility must be 'all' or 'restricted'.".into(),
            ));
        }
        let trimmed_user = self.username.trim();
        if trimmed_user.is_empty() || self.username.len() > 255 {
            return Err(ApiError::BadRequest(
                "Username is required (1–255 characters).".into(),
            ));
        }
        if self.domain.len() > 255 {
            return Err(ApiError::BadRequest(
                "Domain must be 255 characters or fewer.".into(),
            ));
        }
        if let Some(pw) = &self.password {
            if pw.len() > 4096 {
                return Err(ApiError::BadRequest(
                    "Password exceeds maximum length (4096 characters).".into(),
                ));
            }
        }
        if let Some(pk) = &self.private_key {
            if pk.len() > 32768 {
                return Err(ApiError::BadRequest(
                    "SSH private key exceeds maximum length (32 KB).".into(),
                ));
            }
        }
        if let Some(pp) = &self.passphrase {
            if pp.len() > 4096 {
                return Err(ApiError::BadRequest(
                    "Key passphrase exceeds maximum length (4096 characters).".into(),
                ));
            }
        }

        if is_create {
            if auth_type == "password" {
                let has_pw = self
                    .password
                    .as_deref()
                    .is_some_and(|s| !s.is_empty());
                if !has_pw {
                    return Err(ApiError::BadRequest(
                        "Password is required when creating a password shared account.".into(),
                    ));
                }
            } else if auth_type == "ssh-key" {
                let has_pk = self
                    .private_key
                    .as_deref()
                    .is_some_and(|s| !s.trim().is_empty());
                if !has_pk {
                    return Err(ApiError::BadRequest(
                        "SSH private key is required when creating an SSH key shared account."
                            .into(),
                    ));
                }
            }
        }
        Ok(())
    }
}

/// Helper to decode a JSONB column into a typed map safely.
pub fn json_to_string_map(value: Value) -> HashMap<String, String> {
    serde_json::from_value(value).unwrap_or_default()
}

pub fn json_to_opt_string_map(value: Value) -> HashMap<String, Option<String>> {
    serde_json::from_value(value).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_hex_colors() {
        assert!(is_valid_hex_color("#7fc24b"));
        assert!(is_valid_hex_color("#38BDF8"));
        assert!(!is_valid_hex_color("7fc24b"));
        assert!(!is_valid_hex_color("#fff"));
        assert!(!is_valid_hex_color("#zzzzzz"));
    }

    #[test]
    fn rejects_invalid_logo_scheme() {
        let req = UpdateBrandingRequest {
            app_name: "Acme".into(),
            tagline: "Gateway".into(),
            login_message: "".into(),
            footer_text: "".into(),
            logo_url: "javascript:alert(1)".into(),
            accent_color: "#38bdf8".into(),
            theme_mode: "dark".into(),
            surface_tint: "tinted".into(),
        };
        assert!(req.validate().is_err());
    }

    #[test]
    fn validates_security_policy_bounds() {
        let valid = UpdateSecurityPolicyRequest {
            watermark_enabled: true,
            watermark_text: "{username} · {connection}".into(),
            watermark_subtext: "CONFIDENTIAL".into(),
            watermark_opacity: 14,
            watermark_density: "medium".into(),
            watermark_angle: -28,
            watermark_font_size: "md".into(),
            show_recording_indicator: true,
            idle_timeout_minutes: 30,
            require_access_reason: false,
            recording_retention_days: 90,
            allowed_protocols: default_allowed_protocols(),
            audit_retention_days: 365,
            auditor_groups: default_auditor_groups(),
            soc_operator_groups: default_soc_operator_groups(),
            enforce_sso_for_non_admins: false,
        };
        assert!(valid.validate().is_ok());

        let invalid_opacity = UpdateSecurityPolicyRequest {
            watermark_opacity: 80,
            ..valid.clone()
        };
        assert!(invalid_opacity.validate().is_err());

        let invalid_timeout = UpdateSecurityPolicyRequest {
            idle_timeout_minutes: 999,
            ..valid.clone()
        };
        assert!(invalid_timeout.validate().is_err());

        let invalid_retention = UpdateSecurityPolicyRequest {
            recording_retention_days: 5000,
            ..valid.clone()
        };
        assert!(invalid_retention.validate().is_err());

        let invalid_audit_retention = UpdateSecurityPolicyRequest {
            audit_retention_days: 30,
            ..valid.clone()
        };
        assert!(invalid_audit_retention.validate().is_err());

        let empty_protocols = UpdateSecurityPolicyRequest {
            allowed_protocols: vec![],
            ..valid.clone()
        };
        assert!(empty_protocols.validate().is_err());

        let unknown_protocol = UpdateSecurityPolicyRequest {
            allowed_protocols: vec!["ftp".into()],
            ..valid.clone()
        };
        assert!(unknown_protocol.validate().is_err());

        let invalid_density = UpdateSecurityPolicyRequest {
            watermark_density: "ultra".into(),
            ..valid
        };
        assert!(invalid_density.validate().is_err());
    }

    #[test]
    fn normalizes_protocols_and_groups() {
        let protos = normalize_allowed_protocols(&[
            " SSH ".into(),
            "rdp".into(),
            "VNC".into(),
            "ssh".into(),
        ])
        .expect("should normalize valid protocols");
        assert_eq!(protos, vec!["ssh", "rdp", "vnc"]);

        let groups = normalize_group_names(&[
            " Bastion-Auditors ".into(),
            "AUDITORS".into(),
            "".into(),
            "auditors".into(),
        ])
        .expect("should normalize group names");
        assert_eq!(groups, vec!["bastion-auditors", "auditors"]);
    }

    #[test]
    fn validates_template_against_dynamic_allowed_protocols() {
        let tpl = UpsertTemplateRequest {
            name: "VNC Console".into(),
            description: "".into(),
            protocol: "vnc".into(),
            parameters: HashMap::new(),
            attributes: HashMap::new(),
        };
        assert!(tpl.validate(&["ssh".into(), "rdp".into()]).is_err());
        assert!(tpl.validate(&["ssh".into(), "rdp".into(), "vnc".into()]).is_ok());
    }
}
