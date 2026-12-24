-- Shared Accounts (Central Credential Vault) & live connection credential bindings.
-- Secrets (password, SSH private key, passphrase) are encrypted at rest with AES-256-GCM
-- by custom-api before being persisted here and are never returned in API responses.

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
