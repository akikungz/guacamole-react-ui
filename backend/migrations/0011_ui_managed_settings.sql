-- UI-managed organization settings:
-- 1. Allowed protocols, audit retention, dynamic RBAC group names, and SSO enforcement
-- 2. Scheduled directory auto-sync interval for identity providers
-- 3. UI-configured SIEM / Log Forwarding sinks (webhook & syslog)
-- 4. Short-lived OIDC authorization states and one-time login tickets (HA-safe across replicas)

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
