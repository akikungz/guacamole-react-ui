-- Shared active tunnel registry for multi-replica custom-api HA.
-- Allows SOC monitoring, keepalives, and forced session termination to work
-- seamlessly across any replica, with PostgreSQL LISTEN/NOTIFY + heartbeat fallback.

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
