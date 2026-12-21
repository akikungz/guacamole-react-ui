-- Enterprise RBAC, Per-Credential Vault ACL, and Recording Index for Auditor playback.
-- 1. Adds per-credential ACL columns to guac_ui_credentials:
--    - visibility: 'all' (default, backwards compatible) or 'restricted'
--    - allowed_users: usernames allowed to view & bind when restricted
--    - allowed_groups: Guacamole user group identifiers allowed to view & bind when restricted
-- 2. Adds guac_ui_history_recordings so read-only Auditor users can stream session recordings
--    without holding ADMINISTER or connection READ permissions in Guacamole.

ALTER TABLE guac_ui_credentials
    ADD COLUMN IF NOT EXISTS visibility     VARCHAR(16) NOT NULL DEFAULT 'all'
        CHECK (visibility IN ('all', 'restricted')),
    ADD COLUMN IF NOT EXISTS allowed_users  TEXT[]      NOT NULL DEFAULT '{}'::text[],
    ADD COLUMN IF NOT EXISTS allowed_groups TEXT[]      NOT NULL DEFAULT '{}'::text[];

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
