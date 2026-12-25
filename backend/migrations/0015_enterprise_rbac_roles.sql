-- Enterprise Custom Roles (RBAC) and IdP/AD-managed group membership tracking.

CREATE TABLE IF NOT EXISTS guac_ui_roles (
    id          TEXT PRIMARY KEY,
    slug        TEXT NOT NULL UNIQUE,
    name        TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    is_system   BOOLEAN NOT NULL DEFAULT FALSE,
    permissions TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    created_by  TEXT,
    updated_by  TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS guac_ui_role_assignments (
    role_id      TEXT NOT NULL REFERENCES guac_ui_roles(id) ON DELETE CASCADE,
    subject_type TEXT NOT NULL CHECK (subject_type IN ('user', 'group')),
    subject_name TEXT NOT NULL,
    created_by   TEXT,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (role_id, subject_type, subject_name)
);

CREATE INDEX IF NOT EXISTS idx_guac_ui_role_assign_subject
    ON guac_ui_role_assignments (subject_type, LOWER(subject_name));

-- Seed 6 built-in system roles (immutable definitions; assignments are editable).
INSERT INTO guac_ui_roles (id, slug, name, description, is_system, permissions, created_by, updated_by)
VALUES
    (
        'role-auditor',
        'auditor',
        'Auditor (Read-Only)',
        'Read-only access to audit log, CSV export, session history, and recording playback.',
        TRUE,
        ARRAY['audit.read', 'audit.export', 'history.read', 'recordings.play']::TEXT[],
        'system',
        'system'
    ),
    (
        'role-soc-analyst',
        'soc-analyst',
        'SOC Analyst (L1)',
        'View live sessions, audit log, session history, and play recordings without disconnect rights.',
        TRUE,
        ARRAY['sessions.view', 'audit.read', 'history.read', 'recordings.play']::TEXT[],
        'system',
        'system'
    ),
    (
        'role-soc-operator',
        'soc-operator',
        'SOC Operator (L2)',
        'Monitor and force-disconnect active sessions, plus read/export audit logs and replay recordings.',
        TRUE,
        ARRAY['sessions.view', 'sessions.terminate', 'audit.read', 'audit.export', 'history.read', 'recordings.play']::TEXT[],
        'system',
        'system'
    ),
    (
        'role-vault-operator',
        'vault-operator',
        'PAM / Vault Operator',
        'Manage shared credential vault accounts and connection templates.',
        TRUE,
        ARRAY['vault.manage', 'templates.manage']::TEXT[],
        'system',
        'system'
    ),
    (
        'role-security-admin',
        'security-admin',
        'Security & SIEM Admin',
        'Manage security policies, SIEM log sinks, recording retention purges, and audit exports.',
        TRUE,
        ARRAY['security.manage', 'siem.manage', 'recordings.manage', 'audit.read', 'audit.export']::TEXT[],
        'system',
        'system'
    ),
    (
        'role-identity-admin',
        'identity-admin',
        'Identity Admin',
        'Manage OIDC, SAML 2.0, LDAP / Active Directory providers, and SCIM 2.0 provisioning tokens.',
        TRUE,
        ARRAY['identity.manage']::TEXT[],
        'system',
        'system'
    )
ON CONFLICT (slug) DO NOTHING;

-- Backfill legacy group assignments from guac_ui_security_policy.
INSERT INTO guac_ui_role_assignments (role_id, subject_type, subject_name, created_by)
SELECT 'role-auditor', 'group', TRIM(g), 'migration-0015'
FROM guac_ui_security_policy p,
     LATERAL unnest(p.auditor_groups) AS g
WHERE p.id = 1 AND TRIM(g) <> ''
ON CONFLICT (role_id, subject_type, subject_name) DO NOTHING;

INSERT INTO guac_ui_role_assignments (role_id, subject_type, subject_name, created_by)
SELECT 'role-soc-operator', 'group', TRIM(g), 'migration-0015'
FROM guac_ui_security_policy p,
     LATERAL unnest(p.soc_operator_groups) AS g
WHERE p.id = 1 AND TRIM(g) <> ''
ON CONFLICT (role_id, subject_type, subject_name) DO NOTHING;

-- Track IdP/AD-managed group memberships so reconciliation never removes manually assigned local groups.
CREATE TABLE IF NOT EXISTS guac_ui_managed_group_memberships (
    entity_id          INTEGER NOT NULL REFERENCES guacamole_entity(entity_id) ON DELETE CASCADE,
    user_group_id      INTEGER NOT NULL REFERENCES guacamole_user_group(user_group_id) ON DELETE CASCADE,
    source_provider_id TEXT NOT NULL REFERENCES guac_ui_identity_providers(id) ON DELETE CASCADE,
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (entity_id, user_group_id, source_provider_id)
);

CREATE INDEX IF NOT EXISTS idx_guac_ui_managed_gm_user_prov
    ON guac_ui_managed_group_memberships (entity_id, source_provider_id);
