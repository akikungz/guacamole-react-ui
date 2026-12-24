-- Replace vendor-specific Authentik API provider with vendor-neutral open standards:
--   1. SAML 2.0 Service Provider (guac_ui_saml_requests + 'saml' provider_type)
--   2. SCIM 2.0 Server (guac_ui_scim_tokens + guac_ui_scim_mappings)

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

-- Deliberately omits FK to guacamole_entity so migrations succeed regardless of Guacamole initdb order.
CREATE TABLE IF NOT EXISTS guac_ui_scim_mappings (
    entity_id     INT         PRIMARY KEY,
    resource_type VARCHAR(16) NOT NULL CHECK (resource_type IN ('User', 'Group')),
    external_id   TEXT        NOT NULL DEFAULT '',
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_guac_ui_scim_mappings_external
    ON guac_ui_scim_mappings (resource_type, external_id);
