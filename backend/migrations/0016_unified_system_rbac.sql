-- Unified System + Bastion RBAC: project Guacamole system permissions from guac_ui_roles
-- into guacamole_system_permission while tracking managed rows so manual grants outside
-- custom RBAC are never unexpectedly wiped.

CREATE TABLE IF NOT EXISTS guac_ui_managed_system_permissions (
    entity_id  INTEGER NOT NULL REFERENCES guacamole_entity(entity_id) ON DELETE CASCADE,
    permission guacamole_system_permission_type NOT NULL,
    PRIMARY KEY (entity_id, permission)
);

-- Seed 2 additional built-in system roles covering Apache Guacamole system permissions.
INSERT INTO guac_ui_roles (id, slug, name, description, is_system, permissions, created_by, updated_by)
VALUES
    (
        'role-system-admin',
        'system-admin',
        'System Administrator',
        'Full Apache Guacamole and Bastion administrative privileges across all system and governance resources.',
        TRUE,
        ARRAY[
            'system.administer',
            'users.create',
            'groups.create',
            'connections.create',
            'connection_groups.create',
            'sharing_profiles.create',
            'audit.read',
            'audit.export',
            'history.read',
            'recordings.play',
            'recordings.manage',
            'sessions.view',
            'sessions.terminate',
            'vault.manage',
            'templates.manage',
            'siem.manage',
            'security.manage',
            'identity.manage',
            'branding.manage',
            'roles.manage'
        ]::TEXT[],
        'system',
        'system'
    ),
    (
        'role-connection-admin',
        'connection-admin',
        'Connection & Resource Admin',
        'Create connections, connection groups, and sharing profiles, plus manage shared vault accounts and templates.',
        TRUE,
        ARRAY[
            'connections.create',
            'connection_groups.create',
            'sharing_profiles.create',
            'vault.manage',
            'templates.manage'
        ]::TEXT[],
        'system',
        'system'
    )
ON CONFLICT (slug) DO NOTHING;

-- Backfill existing Guacamole ADMINISTER holders into role-system-admin.
INSERT INTO guac_ui_role_assignments (role_id, subject_type, subject_name, created_by)
SELECT 'role-system-admin',
       CASE WHEN e.type = 'USER' THEN 'user' ELSE 'group' END,
       e.name,
       'migration-0016'
FROM guacamole_system_permission sp
JOIN guacamole_entity e ON e.entity_id = sp.entity_id
WHERE sp.permission = 'ADMINISTER'
  AND e.type IN ('USER', 'USER_GROUP')
ON CONFLICT (role_id, subject_type, subject_name) DO NOTHING;

-- Track existing system permissions for those backfilled admin entities as RBAC-managed.
INSERT INTO guac_ui_managed_system_permissions (entity_id, permission)
SELECT sp.entity_id, sp.permission
FROM guacamole_system_permission sp
WHERE sp.entity_id IN (
    SELECT sp2.entity_id
    FROM guacamole_system_permission sp2
    WHERE sp2.permission = 'ADMINISTER'
)
ON CONFLICT (entity_id, permission) DO NOTHING;
