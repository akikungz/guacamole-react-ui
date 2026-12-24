-- Customization tables for the Rust companion API (also applied automatically
-- via SQLx migrations when custom-api starts).

CREATE TABLE IF NOT EXISTS guac_ui_branding (
    id            SMALLINT     PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    app_name      TEXT         NOT NULL DEFAULT 'Guacamole',
    tagline       TEXT         NOT NULL DEFAULT 'Enterprise Remote Access Gateway',
    login_message TEXT         NOT NULL DEFAULT '',
    footer_text   TEXT         NOT NULL DEFAULT '',
    logo_url      TEXT         NOT NULL DEFAULT '',
    accent_color  VARCHAR(7)   NOT NULL DEFAULT '#3b82f6',
    theme_mode    VARCHAR(16)  NOT NULL DEFAULT 'dark'
                  CHECK (theme_mode IN ('dark', 'light', 'system')),
    surface_tint  VARCHAR(16)  NOT NULL DEFAULT 'neutral'
                  CHECK (surface_tint IN ('tinted', 'neutral')),
    updated_by    TEXT,
    updated_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

INSERT INTO guac_ui_branding (id)
VALUES (1)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS guac_ui_templates (
    id          TEXT         PRIMARY KEY,
    name        TEXT         NOT NULL,
    description TEXT         NOT NULL DEFAULT '',
    protocol    VARCHAR(32)  NOT NULL,
    parameters  JSONB        NOT NULL DEFAULT '{}'::jsonb,
    attributes  JSONB        NOT NULL DEFAULT '{}'::jsonb,
    created_by  TEXT,
    updated_by  TEXT,
    created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_guac_ui_templates_protocol
    ON guac_ui_templates (protocol);

CREATE INDEX IF NOT EXISTS idx_guac_ui_templates_updated_at
    ON guac_ui_templates (updated_at DESC);

CREATE TABLE IF NOT EXISTS guac_ui_user_preferences (
    username                     TEXT        PRIMARY KEY,
    language                     VARCHAR(16) NOT NULL DEFAULT 'en',
    timezone                     TEXT        NOT NULL DEFAULT 'UTC',
    show_recent_connections      BOOLEAN     NOT NULL DEFAULT TRUE,
    number_of_recent_connections SMALLINT    NOT NULL DEFAULT 6
                                 CHECK (number_of_recent_connections BETWEEN 1 AND 20),
    touch_mode                   VARCHAR(16) NOT NULL DEFAULT 'touchpad'
                                 CHECK (touch_mode IN ('touchpad', 'touchscreen')),
    input_method                 VARCHAR(16) NOT NULL DEFAULT 'none'
                                 CHECK (input_method IN ('none', 'osk', 'text')),
    osk_layout                   VARCHAR(32) NOT NULL DEFAULT 'en-us-qwerty',
    updated_at                   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS guac_ui_recent_connections (
    username       TEXT        NOT NULL,
    connection_key TEXT        NOT NULL,
    data_source    TEXT        NOT NULL,
    target_type    VARCHAR(4)  NOT NULL CHECK (target_type IN ('c', 'g', 'a')),
    target_id      TEXT        NOT NULL,
    name           TEXT        NOT NULL,
    protocol       VARCHAR(32),
    thumbnail      TEXT,
    last_used      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (username, connection_key)
);

CREATE INDEX IF NOT EXISTS idx_guac_ui_recent_user_used
    ON guac_ui_recent_connections (username, last_used DESC);

CREATE TABLE IF NOT EXISTS guac_ui_security_policy (
    id                       SMALLINT     PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    watermark_enabled        BOOLEAN      NOT NULL DEFAULT TRUE,
    watermark_text           TEXT         NOT NULL DEFAULT '{username} · {connection} · {timestamp}',
    watermark_subtext        TEXT         NOT NULL DEFAULT 'CONFIDENTIAL',
    watermark_opacity        SMALLINT     NOT NULL DEFAULT 14
                             CHECK (watermark_opacity BETWEEN 4 AND 45),
    watermark_density        VARCHAR(16)  NOT NULL DEFAULT 'medium'
                             CHECK (watermark_density IN ('sparse', 'medium', 'dense')),
    watermark_angle          SMALLINT     NOT NULL DEFAULT -28
                             CHECK (watermark_angle BETWEEN -60 AND 60),
    watermark_font_size      VARCHAR(16)  NOT NULL DEFAULT 'md'
                             CHECK (watermark_font_size IN ('sm', 'md', 'lg')),
    show_recording_indicator BOOLEAN      NOT NULL DEFAULT TRUE,
    enforce_recording        BOOLEAN      NOT NULL DEFAULT TRUE,
    idle_timeout_minutes     SMALLINT     NOT NULL DEFAULT 30
                             CHECK (idle_timeout_minutes BETWEEN 0 AND 480),
    require_access_reason    BOOLEAN      NOT NULL DEFAULT FALSE,
    recording_retention_days SMALLINT     NOT NULL DEFAULT 90
                             CHECK (recording_retention_days BETWEEN 0 AND 3650),
    updated_by               TEXT,
    updated_at               TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

INSERT INTO guac_ui_security_policy (id)
VALUES (1)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS guac_ui_favorites (
    username       TEXT        NOT NULL,
    connection_key TEXT        NOT NULL,
    data_source    TEXT        NOT NULL,
    target_type    VARCHAR(4)  NOT NULL CHECK (target_type IN ('c', 'g', 'a')),
    target_id      TEXT        NOT NULL,
    name           TEXT        NOT NULL,
    protocol       VARCHAR(32),
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (username, connection_key)
);

CREATE INDEX IF NOT EXISTS idx_guac_ui_favorites_user
    ON guac_ui_favorites (username, created_at DESC);

CREATE TABLE IF NOT EXISTS guac_ui_audit_events (
    seq         BIGINT,
    id          TEXT        PRIMARY KEY,
    event_type  VARCHAR(64) NOT NULL,
    actor       TEXT        NOT NULL,
    actor_ip    TEXT        NOT NULL DEFAULT '',
    target_type VARCHAR(32) NOT NULL DEFAULT '',
    target_name TEXT        NOT NULL DEFAULT '',
    reason      TEXT        NOT NULL DEFAULT '',
    detail      JSONB       NOT NULL DEFAULT '{}'::jsonb,
    prev_hash   VARCHAR(64) NOT NULL DEFAULT 'GENESIS',
    event_hash  VARCHAR(64) NOT NULL DEFAULT '',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_guac_ui_audit_created
    ON guac_ui_audit_events (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_guac_ui_audit_actor
    ON guac_ui_audit_events (actor);

CREATE INDEX IF NOT EXISTS idx_guac_ui_audit_type
    ON guac_ui_audit_events (event_type);

CREATE TABLE IF NOT EXISTS guac_ui_access_grants (
    grant_id       TEXT        PRIMARY KEY,
    username       TEXT        NOT NULL,
    token_hash     VARCHAR(64) NOT NULL,
    data_source    TEXT        NOT NULL,
    target_type    VARCHAR(4)  NOT NULL CHECK (target_type IN ('c', 'g', 'a')),
    target_id      TEXT        NOT NULL,
    audit_event_id TEXT        NOT NULL,
    use_count      SMALLINT    NOT NULL DEFAULT 0,
    max_uses       SMALLINT    NOT NULL DEFAULT 3,
    expires_at     TIMESTAMPTZ NOT NULL,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_guac_ui_access_grants_lookup
    ON guac_ui_access_grants (token_hash, data_source, target_type, target_id, expires_at DESC);

CREATE TABLE IF NOT EXISTS guac_ui_credentials (
    id                TEXT        PRIMARY KEY,
    name              TEXT        NOT NULL,
    description       TEXT        NOT NULL DEFAULT '',
    auth_type         VARCHAR(16) NOT NULL CHECK (auth_type IN ('password', 'ssh-key')),
    username          TEXT        NOT NULL,
    domain            TEXT        NOT NULL DEFAULT '',
    secret_password   TEXT        NOT NULL DEFAULT '',
    secret_priv_key   TEXT        NOT NULL DEFAULT '',
    secret_passphrase TEXT        NOT NULL DEFAULT '',
    visibility        VARCHAR(16) NOT NULL DEFAULT 'all'
                      CHECK (visibility IN ('all', 'restricted')),
    allowed_users     TEXT[]      NOT NULL DEFAULT '{}'::text[],
    allowed_groups    TEXT[]      NOT NULL DEFAULT '{}'::text[],
    created_by        TEXT,
    updated_by        TEXT,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_guac_ui_credentials_updated_at
    ON guac_ui_credentials (updated_at DESC);

CREATE TABLE IF NOT EXISTS guac_ui_connection_credentials (
    data_source   TEXT        NOT NULL,
    connection_id TEXT        NOT NULL,
    credential_id TEXT        NOT NULL REFERENCES guac_ui_credentials(id) ON DELETE CASCADE,
    updated_by    TEXT,
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (data_source, connection_id)
);

CREATE INDEX IF NOT EXISTS idx_guac_ui_conn_creds_cred_id
    ON guac_ui_connection_credentials (credential_id);

CREATE TABLE IF NOT EXISTS guac_ui_history_recordings (
    data_source TEXT        NOT NULL,
    history_id  TEXT        NOT NULL,
    uuid        TEXT        NOT NULL,
    log_name    TEXT        NOT NULL DEFAULT 'recording',
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (data_source, history_id, log_name)
);

CREATE INDEX IF NOT EXISTS idx_guac_ui_history_recordings_uuid
    ON guac_ui_history_recordings (uuid);

CREATE TABLE IF NOT EXISTS guac_ui_identity_providers (
    id                  TEXT        PRIMARY KEY,
    name                TEXT        NOT NULL,
    provider_type       VARCHAR(16) NOT NULL CHECK (provider_type IN ('ldap', 'oidc', 'saml')),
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

CREATE TABLE IF NOT EXISTS guac_ui_active_tunnels (
    session_id     TEXT        PRIMARY KEY,
    instance_id    TEXT        NOT NULL,
    username       TEXT        NOT NULL,
    token_hash     VARCHAR(64) NOT NULL,
    data_source    TEXT        NOT NULL,
    target_type    VARCHAR(4)  NOT NULL,
    target_id      TEXT        NOT NULL,
    actor_ip       TEXT        NOT NULL DEFAULT '',
    started_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_input_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    heartbeat_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    kill_requested BOOLEAN     NOT NULL DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS idx_guac_ui_active_tunnels_instance
    ON guac_ui_active_tunnels (instance_id);
CREATE INDEX IF NOT EXISTS idx_guac_ui_active_tunnels_heartbeat
    ON guac_ui_active_tunnels (heartbeat_at DESC);
CREATE INDEX IF NOT EXISTS idx_guac_ui_active_tunnels_token
    ON guac_ui_active_tunnels (token_hash);

-- UI-managed organization settings (synced with backend/migrations/0011_ui_managed_settings.sql)
ALTER TABLE guac_ui_security_policy
    ADD COLUMN IF NOT EXISTS allowed_protocols TEXT[] NOT NULL DEFAULT ARRAY['ssh', 'rdp']::text[],
    ADD COLUMN IF NOT EXISTS audit_retention_days SMALLINT NOT NULL DEFAULT 365
        CHECK (audit_retention_days BETWEEN 90 AND 3650),
    ADD COLUMN IF NOT EXISTS auditor_groups TEXT[] NOT NULL DEFAULT ARRAY['bastion-auditors', 'auditors']::text[],
    ADD COLUMN IF NOT EXISTS soc_operator_groups TEXT[] NOT NULL DEFAULT ARRAY['bastion-soc', 'soc-operators']::text[],
    ADD COLUMN IF NOT EXISTS enforce_sso_for_non_admins BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE guac_ui_identity_providers
    ADD COLUMN IF NOT EXISTS sync_interval_minutes SMALLINT NOT NULL DEFAULT 0
        CHECK (sync_interval_minutes BETWEEN 0 AND 1440);

CREATE TABLE IF NOT EXISTS guac_ui_log_sinks (
    id                   TEXT        PRIMARY KEY,
    name                 TEXT        NOT NULL,
    sink_type            VARCHAR(16) NOT NULL CHECK (sink_type IN ('webhook', 'syslog')),
    enabled              BOOLEAN     NOT NULL DEFAULT TRUE,
    description          TEXT        NOT NULL DEFAULT '',
    config               JSONB       NOT NULL DEFAULT '{}'::jsonb,
    secret_encrypted     TEXT        NOT NULL DEFAULT '',
    event_filter         TEXT[]      NOT NULL DEFAULT '{}'::text[],
    last_delivery_at     TIMESTAMPTZ,
    last_delivery_status VARCHAR(16),
    last_delivery_error  TEXT        NOT NULL DEFAULT '',
    delivered_count      BIGINT      NOT NULL DEFAULT 0,
    failed_count         BIGINT      NOT NULL DEFAULT 0,
    created_by           TEXT,
    updated_by           TEXT,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_guac_ui_log_sinks_enabled_type
    ON guac_ui_log_sinks (enabled, sink_type);

CREATE TABLE IF NOT EXISTS guac_ui_oidc_states (
    state         TEXT        PRIMARY KEY,
    provider_id   TEXT        NOT NULL,
    code_verifier TEXT        NOT NULL,
    nonce         TEXT        NOT NULL,
    redirect_uri  TEXT        NOT NULL,
    return_to     TEXT        NOT NULL DEFAULT '/',
    expires_at    TIMESTAMPTZ NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_guac_ui_oidc_states_expires
    ON guac_ui_oidc_states (expires_at);

CREATE TABLE IF NOT EXISTS guac_ui_oidc_tickets (
    ticket                 TEXT        PRIMARY KEY,
    auth_payload_encrypted TEXT        NOT NULL,
    username               TEXT        NOT NULL,
    provider_name          TEXT        NOT NULL DEFAULT '',
    expires_at             TIMESTAMPTZ NOT NULL,
    created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_guac_ui_oidc_tickets_expires
    ON guac_ui_oidc_tickets (expires_at);

-- Vendor-neutral SAML 2.0 SP & SCIM 2.0 Server (synced with backend/migrations/0012_scim_and_saml.sql)
DELETE FROM guac_ui_identity_providers WHERE provider_type = 'authentik';

ALTER TABLE guac_ui_identity_providers
    DROP CONSTRAINT IF EXISTS guac_ui_identity_providers_provider_type_check;

ALTER TABLE guac_ui_identity_providers
    ADD CONSTRAINT guac_ui_identity_providers_provider_type_check
    CHECK (provider_type IN ('ldap', 'oidc', 'saml'));

CREATE TABLE IF NOT EXISTS guac_ui_saml_requests (
    request_id  TEXT        PRIMARY KEY,
    provider_id TEXT        NOT NULL,
    return_to   TEXT        NOT NULL DEFAULT '/',
    expires_at  TIMESTAMPTZ NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_guac_ui_saml_requests_expires
    ON guac_ui_saml_requests (expires_at);

CREATE TABLE IF NOT EXISTS guac_ui_scim_tokens (
    id            TEXT        PRIMARY KEY,
    name          TEXT        NOT NULL,
    description   TEXT        NOT NULL DEFAULT '',
    token_prefix  VARCHAR(16) NOT NULL,
    token_hash    VARCHAR(64) NOT NULL UNIQUE,
    enabled       BOOLEAN     NOT NULL DEFAULT TRUE,
    last_used_at  TIMESTAMPTZ,
    last_used_ip  TEXT        NOT NULL DEFAULT '',
    request_count BIGINT      NOT NULL DEFAULT 0,
    created_by    TEXT,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at    TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS guac_ui_scim_mappings (
    entity_id     INT         PRIMARY KEY,
    resource_type VARCHAR(16) NOT NULL CHECK (resource_type IN ('User', 'Group')),
    external_id   TEXT        NOT NULL DEFAULT '',
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_guac_ui_scim_mappings_external
    ON guac_ui_scim_mappings (resource_type, external_id);
