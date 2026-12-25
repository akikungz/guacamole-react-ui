use std::collections::BTreeSet;

use serde::Serialize;
use sqlx::PgPool;

use crate::error::{ApiError, ApiResult};

pub const PERM_AUDIT_READ: &str = "audit.read";
pub const PERM_AUDIT_EXPORT: &str = "audit.export";
pub const PERM_HISTORY_READ: &str = "history.read";
pub const PERM_RECORDINGS_PLAY: &str = "recordings.play";
pub const PERM_RECORDINGS_MANAGE: &str = "recordings.manage";
pub const PERM_SESSIONS_VIEW: &str = "sessions.view";
pub const PERM_SESSIONS_TERMINATE: &str = "sessions.terminate";
pub const PERM_VAULT_MANAGE: &str = "vault.manage";
pub const PERM_TEMPLATES_MANAGE: &str = "templates.manage";
pub const PERM_SIEM_MANAGE: &str = "siem.manage";
pub const PERM_SECURITY_MANAGE: &str = "security.manage";
pub const PERM_IDENTITY_MANAGE: &str = "identity.manage";
pub const PERM_BRANDING_MANAGE: &str = "branding.manage";
pub const PERM_ROLES_MANAGE: &str = "roles.manage";

pub const ALL_PERMISSIONS: &[&str] = &[
    PERM_AUDIT_READ,
    PERM_AUDIT_EXPORT,
    PERM_HISTORY_READ,
    PERM_RECORDINGS_PLAY,
    PERM_RECORDINGS_MANAGE,
    PERM_SESSIONS_VIEW,
    PERM_SESSIONS_TERMINATE,
    PERM_VAULT_MANAGE,
    PERM_TEMPLATES_MANAGE,
    PERM_SIEM_MANAGE,
    PERM_SECURITY_MANAGE,
    PERM_IDENTITY_MANAGE,
    PERM_BRANDING_MANAGE,
    PERM_ROLES_MANAGE,
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PermissionMeta {
    pub id: &'static str,
    pub label: &'static str,
    pub category: &'static str,
    pub description: &'static str,
}

pub const PERMISSION_CATALOG: &[PermissionMeta] = &[
    PermissionMeta {
        id: PERM_AUDIT_READ,
        label: "View Audit Log & Verify Chain",
        category: "Audit & Compliance",
        description: "Read governance audit events, verify SHA-256 hash chain integrity, and read Prometheus metrics.",
    },
    PermissionMeta {
        id: PERM_AUDIT_EXPORT,
        label: "Export Audit CSV",
        category: "Audit & Compliance",
        description: "Download filtered governance audit event logs as CSV reports.",
    },
    PermissionMeta {
        id: PERM_HISTORY_READ,
        label: "View Session History",
        category: "Audit & Compliance",
        description: "Browse historical connection logs across all users without connection read grants.",
    },
    PermissionMeta {
        id: PERM_RECORDINGS_PLAY,
        label: "Play Session Recordings",
        category: "Audit & Compliance",
        description: "Stream and inspect recorded session playback files.",
    },
    PermissionMeta {
        id: PERM_RECORDINGS_MANAGE,
        label: "Manage Recording Retention",
        category: "Audit & Compliance",
        description: "Inspect recording storage usage and trigger manual retention purges.",
    },
    PermissionMeta {
        id: PERM_SESSIONS_VIEW,
        label: "View Active Sessions",
        category: "SOC & Live Monitoring",
        description: "Monitor currently open remote sessions across all HA gateway replicas.",
    },
    PermissionMeta {
        id: PERM_SESSIONS_TERMINATE,
        label: "Terminate Active Sessions",
        category: "SOC & Live Monitoring",
        description: "Force-disconnect active user sessions immediately (implies viewing live sessions).",
    },
    PermissionMeta {
        id: PERM_VAULT_MANAGE,
        label: "Manage Shared Accounts",
        category: "PAM & Provisioning",
        description: "Create, update, inspect bindings, and delete encrypted shared vault credentials.",
    },
    PermissionMeta {
        id: PERM_TEMPLATES_MANAGE,
        label: "Manage Connection Templates",
        category: "PAM & Provisioning",
        description: "Create, edit, import, and delete reusable connection templates.",
    },
    PermissionMeta {
        id: PERM_SIEM_MANAGE,
        label: "Manage SIEM & Log Sinks",
        category: "Platform Administration",
        description: "Configure, test, and delete Webhook and Syslog forwarding sinks.",
    },
    PermissionMeta {
        id: PERM_SECURITY_MANAGE,
        label: "Manage Security Policy",
        category: "Platform Administration",
        description: "Update watermarks, idle timeouts, protocol allowlists, retention windows, and SSO enforcement.",
    },
    PermissionMeta {
        id: PERM_IDENTITY_MANAGE,
        label: "Manage Identity & SCIM",
        category: "Platform Administration",
        description: "Configure OIDC, SAML 2.0, LDAP / AD providers, directory sync, and SCIM 2.0 tokens.",
    },
    PermissionMeta {
        id: PERM_BRANDING_MANAGE,
        label: "Manage Branding & Theme",
        category: "Platform Administration",
        description: "Customize application name, logos, login notices, palette, and theme mode.",
    },
    PermissionMeta {
        id: PERM_ROLES_MANAGE,
        label: "Manage Roles & Assignments",
        category: "Platform Administration",
        description: "Create, edit, delete custom Bastion roles and assign roles to users or groups.",
    },
];

pub fn is_valid_permission(perm: &str) -> bool {
    ALL_PERMISSIONS.contains(&perm)
}

pub fn normalize_and_validate_permissions(raw: &[String]) -> ApiResult<Vec<String>> {
    let mut set = BTreeSet::new();
    for item in raw {
        let p = item.trim();
        if p.is_empty() {
            continue;
        }
        if !is_valid_permission(p) {
            return Err(ApiError::BadRequest(format!(
                "Unknown Bastion permission '{p}'."
            )));
        }
        set.insert(p.to_string());
    }
    if set.is_empty() {
        return Err(ApiError::BadRequest(
            "A role must grant at least one permission.".into(),
        ));
    }
    Ok(set.into_iter().collect())
}

pub fn validate_role_slug(raw: &str) -> ApiResult<String> {
    let slug = raw.trim().to_ascii_lowercase();
    let valid_len = (2..=63).contains(&slug.len());
    let first_ok = slug
        .as_bytes()
        .first()
        .is_some_and(|b| b.is_ascii_lowercase() || b.is_ascii_digit());
    let rest_ok = slug
        .bytes()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_');
    if !valid_len || !first_ok || !rest_ok {
        return Err(ApiError::BadRequest(
            "Role slug must be 2-63 characters, start with a letter or digit, and use only lowercase letters, digits, '-' or '_'."
                .into(),
        ));
    }
    Ok(slug)
}

pub(crate) fn augment_builtin_permissions(
    mut roles: BTreeSet<String>,
    mut perms: BTreeSet<String>,
    is_admin: bool,
    can_create_connection: bool,
) -> (Vec<String>, Vec<String>) {
    if is_admin {
        roles.insert("system-admin".to_string());
        for p in ALL_PERMISSIONS {
            perms.insert((*p).to_string());
        }
    }
    if can_create_connection {
        perms.insert(PERM_VAULT_MANAGE.to_string());
        perms.insert(PERM_TEMPLATES_MANAGE.to_string());
    }
    if perms.contains(PERM_SESSIONS_TERMINATE) {
        perms.insert(PERM_SESSIONS_VIEW.to_string());
    }
    (roles.into_iter().collect(), perms.into_iter().collect())
}

/// Resolve assigned Bastion role slugs and effective permissions for a user.
pub async fn resolve_user_rbac(
    db: &PgPool,
    username: &str,
    groups: &[String],
    is_admin: bool,
    can_create_connection: bool,
) -> (Vec<String>, Vec<String>) {
    let lower_groups: Vec<String> = groups
        .iter()
        .map(|g| g.trim().to_ascii_lowercase())
        .filter(|g| !g.is_empty())
        .collect();

    let rows: Result<Vec<(String, Vec<String>)>, sqlx::Error> = sqlx::query_as(
        r#"
        SELECT DISTINCT r.slug, r.permissions
        FROM guac_ui_roles r
        JOIN guac_ui_role_assignments a ON a.role_id = r.id
        WHERE (a.subject_type = 'user' AND LOWER(a.subject_name) = LOWER($1))
           OR (a.subject_type = 'group' AND LOWER(a.subject_name) = ANY($2))
        "#,
    )
    .bind(username)
    .bind(&lower_groups)
    .fetch_all(db)
    .await;

    let mut roles = BTreeSet::new();
    let mut perms = BTreeSet::new();
    match rows {
        Ok(list) => {
            for (slug, role_perms) in list {
                roles.insert(slug);
                for p in role_perms {
                    if is_valid_permission(&p) {
                        perms.insert(p);
                    }
                }
            }
        }
        Err(err) => {
            tracing::warn!(error = %err, username = %username, "Failed to query Bastion role assignments");
        }
    }

    augment_builtin_permissions(roles, perms, is_admin, can_create_connection)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_and_deduplicates_permissions() {
        let out = normalize_and_validate_permissions(&[
            " audit.read ".into(),
            "history.read".into(),
            "audit.read".into(),
        ])
        .expect("should accept known permissions");
        assert_eq!(out, vec!["audit.read", "history.read"]);

        assert!(normalize_and_validate_permissions(&[]).is_err());
        assert!(normalize_and_validate_permissions(&["unknown.perm".into()]).is_err());
    }

    #[test]
    fn validates_role_slugs() {
        assert_eq!(validate_role_slug("SOC-Tier1").unwrap(), "soc-tier1");
        assert_eq!(validate_role_slug("audit_ro").unwrap(), "audit_ro");
        assert!(validate_role_slug("a").is_err());
        assert!(validate_role_slug("-bad").is_err());
        assert!(validate_role_slug("has space").is_err());
    }

    #[test]
    fn augments_admin_and_create_connection_permissions() {
        let (roles, perms) =
            augment_builtin_permissions(BTreeSet::new(), BTreeSet::new(), true, false);
        assert!(roles.contains(&"system-admin".to_string()));
        assert_eq!(perms.len(), ALL_PERMISSIONS.len());

        let (_, vault_perms) =
            augment_builtin_permissions(BTreeSet::new(), BTreeSet::new(), false, true);
        assert!(vault_perms.contains(&PERM_VAULT_MANAGE.to_string()));
        assert!(vault_perms.contains(&PERM_TEMPLATES_MANAGE.to_string()));
        assert!(!vault_perms.contains(&PERM_AUDIT_READ.to_string()));

        let mut term = BTreeSet::new();
        term.insert(PERM_SESSIONS_TERMINATE.to_string());
        let (_, implied) = augment_builtin_permissions(BTreeSet::new(), term, false, false);
        assert!(implied.contains(&PERM_SESSIONS_VIEW.to_string()));
    }
}
