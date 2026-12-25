use std::collections::BTreeSet;

use serde::Serialize;
use sqlx::{PgPool, Postgres, Transaction};

use crate::error::{ApiError, ApiResult};

// Apache Guacamole System Permissions (projected into guacamole_system_permission)
pub const PERM_SYSTEM_ADMINISTER: &str = "system.administer";
pub const PERM_USERS_CREATE: &str = "users.create";
pub const PERM_GROUPS_CREATE: &str = "groups.create";
pub const PERM_CONNECTIONS_CREATE: &str = "connections.create";
pub const PERM_CONNECTION_GROUPS_CREATE: &str = "connection_groups.create";
pub const PERM_SHARING_PROFILES_CREATE: &str = "sharing_profiles.create";

// Bastion Gateway & Governance Permissions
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
    PERM_SYSTEM_ADMINISTER,
    PERM_USERS_CREATE,
    PERM_GROUPS_CREATE,
    PERM_CONNECTIONS_CREATE,
    PERM_CONNECTION_GROUPS_CREATE,
    PERM_SHARING_PROFILES_CREATE,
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
        id: PERM_SYSTEM_ADMINISTER,
        label: "Administer System",
        category: "Guacamole System & Resources",
        description: "Full administrative access to all Apache Guacamole and Bastion resources (implies all permissions).",
    },
    PermissionMeta {
        id: PERM_USERS_CREATE,
        label: "Create Users",
        category: "Guacamole System & Resources",
        description: "Create new user accounts in Apache Guacamole.",
    },
    PermissionMeta {
        id: PERM_GROUPS_CREATE,
        label: "Create User Groups",
        category: "Guacamole System & Resources",
        description: "Create new user groups in Apache Guacamole.",
    },
    PermissionMeta {
        id: PERM_CONNECTIONS_CREATE,
        label: "Create Connections",
        category: "Guacamole System & Resources",
        description: "Create new remote connections (also implies vault and template management).",
    },
    PermissionMeta {
        id: PERM_CONNECTION_GROUPS_CREATE,
        label: "Create Connection Groups",
        category: "Guacamole System & Resources",
        description: "Create new connection folders and load-balancing pools.",
    },
    PermissionMeta {
        id: PERM_SHARING_PROFILES_CREATE,
        label: "Create Sharing Profiles",
        category: "Guacamole System & Resources",
        description: "Create new session sharing profiles.",
    },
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

pub fn to_guac_system_permission(perm: &str) -> Option<&'static str> {
    match perm {
        PERM_SYSTEM_ADMINISTER => Some("ADMINISTER"),
        PERM_USERS_CREATE => Some("CREATE_USER"),
        PERM_GROUPS_CREATE => Some("CREATE_USER_GROUP"),
        PERM_CONNECTIONS_CREATE => Some("CREATE_CONNECTION"),
        PERM_CONNECTION_GROUPS_CREATE => Some("CREATE_CONNECTION_GROUP"),
        PERM_SHARING_PROFILES_CREATE => Some("CREATE_SHARING_PROFILE"),
        _ => None,
    }
}

pub fn from_guac_system_permission(guac_perm: &str) -> Option<&'static str> {
    match guac_perm {
        "ADMINISTER" => Some(PERM_SYSTEM_ADMINISTER),
        "CREATE_USER" => Some(PERM_USERS_CREATE),
        "CREATE_USER_GROUP" => Some(PERM_GROUPS_CREATE),
        "CREATE_CONNECTION" => Some(PERM_CONNECTIONS_CREATE),
        "CREATE_CONNECTION_GROUP" => Some(PERM_CONNECTION_GROUPS_CREATE),
        "CREATE_SHARING_PROFILE" => Some(PERM_SHARING_PROFILES_CREATE),
        _ => None,
    }
}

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
    guac_system_perms: &[String],
) -> (Vec<String>, Vec<String>) {
    for gp in guac_system_perms {
        if let Some(mapped) = from_guac_system_permission(gp.trim()) {
            perms.insert(mapped.to_string());
        }
    }
    if is_admin || perms.contains(PERM_SYSTEM_ADMINISTER) {
        roles.insert("system-admin".to_string());
        for p in ALL_PERMISSIONS {
            perms.insert((*p).to_string());
        }
    }
    if perms.contains(PERM_CONNECTIONS_CREATE) {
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
    guac_system_perms: &[String],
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

    augment_builtin_permissions(roles, perms, is_admin, guac_system_perms)
}

/// Check whether at least one enabled Guacamole user holds `ADMINISTER` (directly or via enabled groups).
pub async fn has_active_system_admin_tx(tx: &mut Transaction<'_, Postgres>) -> ApiResult<bool> {
    let exists: Option<i32> = sqlx::query_scalar(
        r#"
        WITH RECURSIVE admin_entities AS (
            SELECT sp.entity_id
            FROM guacamole_system_permission sp
            WHERE sp.permission = 'ADMINISTER'::guacamole_system_permission_type
            UNION
            SELECT m.member_entity_id
            FROM admin_entities ae
            JOIN guacamole_user_group g ON g.entity_id = ae.entity_id
            JOIN guacamole_user_group_member m ON m.user_group_id = g.user_group_id
            WHERE g.disabled = FALSE
        )
        SELECT 1
        FROM admin_entities ae
        JOIN guacamole_user u ON u.entity_id = ae.entity_id
        WHERE u.disabled = FALSE
        LIMIT 1
        "#,
    )
    .fetch_optional(&mut **tx)
    .await?;
    Ok(exists.is_some())
}

/// Project Guacamole system permissions from `guac_ui_roles` assigned to `(subject_type, subject_name)`
/// into `guacamole_system_permission`, tracking RBAC-managed rows in `guac_ui_managed_system_permissions`
/// so grants added outside custom RBAC are preserved safely.
pub async fn sync_subject_system_permissions_tx(
    tx: &mut Transaction<'_, Postgres>,
    subject_type: &str,
    subject_name: &str,
) -> ApiResult<()> {
    let entity_type = match subject_type {
        "user" => "USER",
        "group" => "USER_GROUP",
        _ => return Ok(()),
    };

    let entity_id: Option<i32> = sqlx::query_scalar(
        r#"
        SELECT entity_id
        FROM guacamole_entity
        WHERE type = $1::guacamole_entity_type AND LOWER(name) = LOWER($2)
        LIMIT 1
        "#,
    )
    .bind(entity_type)
    .bind(subject_name.trim())
    .fetch_optional(&mut **tx)
    .await?;

    let Some(entity_id) = entity_id else {
        // Pre-configured subject not yet synced/created in Guacamole; will project on creation.
        return Ok(());
    };

    let role_perm_rows: Vec<(Vec<String>,)> = sqlx::query_as(
        r#"
        SELECT r.permissions
        FROM guac_ui_role_assignments a
        JOIN guac_ui_roles r ON r.id = a.role_id
        WHERE a.subject_type = $1 AND LOWER(a.subject_name) = LOWER($2)
        "#,
    )
    .bind(subject_type)
    .bind(subject_name.trim())
    .fetch_all(&mut **tx)
    .await?;

    let mut desired: BTreeSet<&'static str> = BTreeSet::new();
    for (perms,) in role_perm_rows {
        for p in perms {
            if let Some(gp) = to_guac_system_permission(&p) {
                desired.insert(gp);
            }
        }
    }

    for &gp in &desired {
        sqlx::query(
            r#"
            INSERT INTO guacamole_system_permission (entity_id, permission)
            VALUES ($1, $2::text::guacamole_system_permission_type)
            ON CONFLICT (entity_id, permission) DO NOTHING
            "#,
        )
        .bind(entity_id)
        .bind(gp)
        .execute(&mut **tx)
        .await?;

        sqlx::query(
            r#"
            INSERT INTO guac_ui_managed_system_permissions (entity_id, permission)
            VALUES ($1, $2::text::guacamole_system_permission_type)
            ON CONFLICT (entity_id, permission) DO NOTHING
            "#,
        )
        .bind(entity_id)
        .bind(gp)
        .execute(&mut **tx)
        .await?;
    }

    let managed: Vec<String> = sqlx::query_scalar(
        r#"
        SELECT permission::text
        FROM guac_ui_managed_system_permissions
        WHERE entity_id = $1
        "#,
    )
    .bind(entity_id)
    .fetch_all(&mut **tx)
    .await?;

    for old_gp in managed {
        if desired.contains(old_gp.as_str()) {
            continue;
        }
        sqlx::query(
            r#"
            DELETE FROM guac_ui_managed_system_permissions
            WHERE entity_id = $1 AND permission = $2::text::guacamole_system_permission_type
            "#,
        )
        .bind(entity_id)
        .bind(&old_gp)
        .execute(&mut **tx)
        .await?;

        sqlx::query(
            r#"
            DELETE FROM guacamole_system_permission
            WHERE entity_id = $1 AND permission = $2::text::guacamole_system_permission_type
            "#,
        )
        .bind(entity_id)
        .bind(&old_gp)
        .execute(&mut **tx)
        .await?;
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_and_deduplicates_permissions() {
        let out = normalize_and_validate_permissions(&[
            " audit.read ".into(),
            "connections.create".into(),
            "audit.read".into(),
        ])
        .expect("should accept known permissions");
        assert_eq!(out, vec!["audit.read", "connections.create"]);

        assert!(normalize_and_validate_permissions(&[]).is_err());
        assert!(normalize_and_validate_permissions(&["unknown.perm".into()]).is_err());
    }

    #[test]
    fn maps_guac_system_permissions_roundtrip() {
        let pairs = [
            (PERM_SYSTEM_ADMINISTER, "ADMINISTER"),
            (PERM_USERS_CREATE, "CREATE_USER"),
            (PERM_GROUPS_CREATE, "CREATE_USER_GROUP"),
            (PERM_CONNECTIONS_CREATE, "CREATE_CONNECTION"),
            (PERM_CONNECTION_GROUPS_CREATE, "CREATE_CONNECTION_GROUP"),
            (PERM_SHARING_PROFILES_CREATE, "CREATE_SHARING_PROFILE"),
        ];
        for (bastion, guac) in pairs {
            assert_eq!(to_guac_system_permission(bastion), Some(guac));
            assert_eq!(from_guac_system_permission(guac), Some(bastion));
        }
        assert_eq!(to_guac_system_permission(PERM_AUDIT_READ), None);
        assert_eq!(from_guac_system_permission("AUDIT"), None);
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
            augment_builtin_permissions(BTreeSet::new(), BTreeSet::new(), true, &[]);
        assert!(roles.contains(&"system-admin".to_string()));
        assert_eq!(perms.len(), ALL_PERMISSIONS.len());

        let (_, vault_perms) = augment_builtin_permissions(
            BTreeSet::new(),
            BTreeSet::new(),
            false,
            &["CREATE_CONNECTION".into()],
        );
        assert!(vault_perms.contains(&PERM_CONNECTIONS_CREATE.to_string()));
        assert!(vault_perms.contains(&PERM_VAULT_MANAGE.to_string()));
        assert!(vault_perms.contains(&PERM_TEMPLATES_MANAGE.to_string()));
        assert!(!vault_perms.contains(&PERM_AUDIT_READ.to_string()));

        let mut term = BTreeSet::new();
        term.insert(PERM_SESSIONS_TERMINATE.to_string());
        let (_, implied) = augment_builtin_permissions(BTreeSet::new(), term, false, &[]);
        assert!(implied.contains(&PERM_SESSIONS_VIEW.to_string()));
    }
}
