use std::collections::HashMap;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::ApiError;

const MAX_LOGO_LEN: usize = 768 * 1024; // ~512 KB binary encoded as base64 data URI
const MAX_THUMBNAIL_LEN: usize = 256 * 1024;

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
    pub fn validate(&self) -> Result<(), ApiError> {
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
        let proto = self.protocol.trim().to_lowercase();
        if proto.is_empty()
            || proto.len() > 32
            || !proto.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        {
            return Err(ApiError::BadRequest("Invalid protocol identifier.".into()));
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
    pub updated_by: Option<String>,
    pub updated_at: DateTime<Utc>,
}

fn default_idle_timeout() -> i16 {
    30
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

        let invalid_density = UpdateSecurityPolicyRequest {
            watermark_density: "ultra".into(),
            ..valid
        };
        assert!(invalid_density.validate().is_err());
    }
}
