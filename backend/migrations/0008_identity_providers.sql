-- Identity Providers (Authentik API, LDAP / AD, OpenID Connect) for UI-managed
-- directory connection testing and user/group synchronization into PostgreSQL.

CREATE TABLE IF NOT EXISTS guac_ui_identity_providers (
    id                  TEXT        PRIMARY KEY,
    name                TEXT        NOT NULL,
    provider_type       VARCHAR(16) NOT NULL CHECK (provider_type IN ('authentik', 'ldap', 'oidc')),
    enabled             BOOLEAN     NOT NULL DEFAULT TRUE,
    description         TEXT        NOT NULL DEFAULT '',
    config              JSONB       NOT NULL DEFAULT '{}'::jsonb,
    secret_encrypted    TEXT        NOT NULL DEFAULT '',
    last_sync_at        TIMESTAMPTZ,
    last_sync_status    VARCHAR(16),
    last_sync_summary   TEXT        NOT NULL DEFAULT '',
    synced_users_count  INT         NOT NULL DEFAULT 0,
    synced_groups_count INT         NOT NULL DEFAULT 0,
    created_by          TEXT,
    updated_by          TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_guac_ui_identity_providers_type
    ON guac_ui_identity_providers (provider_type);
