-- Extend security policy with idle timeout & optional pre-session access reason,
-- plus per-user favorite connections and enterprise governance audit log.

ALTER TABLE guac_ui_security_policy
    ADD COLUMN IF NOT EXISTS idle_timeout_minutes  SMALLINT NOT NULL DEFAULT 30
        CHECK (idle_timeout_minutes BETWEEN 0 AND 480),
    ADD COLUMN IF NOT EXISTS require_access_reason BOOLEAN  NOT NULL DEFAULT FALSE;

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
    id          TEXT        PRIMARY KEY,
    event_type  VARCHAR(64) NOT NULL,
    actor       TEXT        NOT NULL,
    target_type VARCHAR(32) NOT NULL DEFAULT '',
    target_name TEXT        NOT NULL DEFAULT '',
    reason      TEXT        NOT NULL DEFAULT '',
    detail      JSONB       NOT NULL DEFAULT '{}'::jsonb,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_guac_ui_audit_created
    ON guac_ui_audit_events (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_guac_ui_audit_actor
    ON guac_ui_audit_events (actor);

CREATE INDEX IF NOT EXISTS idx_guac_ui_audit_type
    ON guac_ui_audit_events (event_type);
