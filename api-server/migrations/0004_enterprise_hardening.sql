-- Enterprise Bastion hardening:
-- 1. Server-side access justification grants (required before tunnel connect when enabled)
-- 2. Append-only, SHA-256 hash-chained audit events with actor IP tracking
-- 3. Database-level mandatory session recording triggers on Guacamole connections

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

-- ---- Tamper-evident append-only audit log -----------------------------------

DROP TRIGGER IF EXISTS trg_guac_ui_audit_prevent_tamper ON guac_ui_audit_events;
DROP TRIGGER IF EXISTS trg_guac_ui_audit_chain_insert ON guac_ui_audit_events;

CREATE SEQUENCE IF NOT EXISTS guac_ui_audit_events_seq_seq;

ALTER TABLE guac_ui_audit_events
    ADD COLUMN IF NOT EXISTS seq BIGINT,
    ADD COLUMN IF NOT EXISTS actor_ip TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS prev_hash VARCHAR(64) NOT NULL DEFAULT 'GENESIS',
    ADD COLUMN IF NOT EXISTS event_hash VARCHAR(64) NOT NULL DEFAULT '';

-- Backfill sequence numbers and SHA-256 chain links on existing rows before locking updates.
DO $$
DECLARE
    v_seq       BIGINT := 0;
    v_prev      VARCHAR(64) := 'GENESIS';
    r           RECORD;
    v_ts        TIMESTAMPTZ;
    v_ms        BIGINT;
    v_canonical TEXT;
    v_hash      VARCHAR(64);
BEGIN
    SELECT COALESCE(MAX(seq), 0) INTO v_seq FROM guac_ui_audit_events;
    SELECT COALESCE(
        (SELECT event_hash
         FROM guac_ui_audit_events
         WHERE seq IS NOT NULL AND event_hash <> ''
         ORDER BY seq DESC
         LIMIT 1),
        'GENESIS'
    ) INTO v_prev;

    FOR r IN
        SELECT id, event_type, actor, actor_ip, target_type, target_name, reason, detail, created_at
        FROM guac_ui_audit_events
        WHERE seq IS NULL OR event_hash = ''
        ORDER BY created_at ASC, id ASC
    LOOP
        v_seq := v_seq + 1;
        v_ts := date_trunc('milliseconds', r.created_at);
        v_ms := (EXTRACT(EPOCH FROM v_ts) * 1000)::bigint;
        v_canonical := v_seq::text || '|' || r.id || '|' || r.event_type || '|' || r.actor || '|'
            || r.actor_ip || '|' || r.target_type || '|' || r.target_name || '|' || r.reason || '|'
            || r.detail::text || '|' || v_ms::text || '|' || v_prev;
        v_hash := encode(sha256(convert_to(v_canonical, 'UTF8')), 'hex');

        UPDATE guac_ui_audit_events
        SET seq = v_seq,
            created_at = v_ts,
            prev_hash = v_prev,
            event_hash = v_hash
        WHERE id = r.id;

        v_prev := v_hash;
    END LOOP;

    PERFORM setval(
        'guac_ui_audit_events_seq_seq',
        GREATEST(COALESCE((SELECT MAX(seq) FROM guac_ui_audit_events), 1), 1),
        EXISTS (SELECT 1 FROM guac_ui_audit_events)
    );
END $$;

ALTER TABLE guac_ui_audit_events
    ALTER COLUMN seq SET DEFAULT nextval('guac_ui_audit_events_seq_seq'),
    ALTER COLUMN seq SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_guac_ui_audit_seq
    ON guac_ui_audit_events (seq);

CREATE OR REPLACE FUNCTION guac_ui_audit_chain_insert()
RETURNS TRIGGER AS $$
DECLARE
    v_prev      VARCHAR(64);
    v_ms        BIGINT;
    v_canonical TEXT;
BEGIN
    PERFORM pg_advisory_xact_lock(948271625);

    IF NEW.seq IS NULL THEN
        NEW.seq := nextval('guac_ui_audit_events_seq_seq');
    END IF;
    NEW.created_at := date_trunc('milliseconds', COALESCE(NEW.created_at, clock_timestamp()));
    NEW.actor_ip := COALESCE(NEW.actor_ip, '');

    SELECT COALESCE(
        (SELECT event_hash FROM guac_ui_audit_events ORDER BY seq DESC LIMIT 1),
        'GENESIS'
    ) INTO v_prev;

    NEW.prev_hash := v_prev;
    v_ms := (EXTRACT(EPOCH FROM NEW.created_at) * 1000)::bigint;
    v_canonical := NEW.seq::text || '|' || NEW.id || '|' || NEW.event_type || '|' || NEW.actor || '|'
        || NEW.actor_ip || '|' || NEW.target_type || '|' || NEW.target_name || '|' || NEW.reason || '|'
        || NEW.detail::text || '|' || v_ms::text || '|' || NEW.prev_hash;
    NEW.event_hash := encode(sha256(convert_to(v_canonical, 'UTF8')), 'hex');

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_guac_ui_audit_chain_insert
    BEFORE INSERT ON guac_ui_audit_events
    FOR EACH ROW
    EXECUTE FUNCTION guac_ui_audit_chain_insert();

CREATE OR REPLACE FUNCTION guac_ui_audit_prevent_tamper()
RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'guac_ui_audit_events is append-only; UPDATE is prohibited.';
    END IF;
    IF TG_OP = 'DELETE' THEN
        IF current_setting('guac.audit_retention_prune', true) = '1'
           AND OLD.created_at < NOW() - INTERVAL '90 days' THEN
            RETURN OLD;
        END IF;
        RAISE EXCEPTION 'guac_ui_audit_events is append-only; DELETE is prohibited within the 90-day compliance retention window.';
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_guac_ui_audit_prevent_tamper
    BEFORE UPDATE OR DELETE ON guac_ui_audit_events
    FOR EACH ROW
    EXECUTE FUNCTION guac_ui_audit_prevent_tamper();

-- ---- Database-level mandatory session recording triggers --------------------

CREATE OR REPLACE FUNCTION guac_ui_enforce_recording_for_conn(p_conn_id INTEGER)
RETURNS VOID AS $$
DECLARE
    v_enforce BOOLEAN;
BEGIN
    IF p_conn_id IS NULL THEN
        RETURN;
    END IF;
    IF current_setting('guac.in_recording_trigger', true) = '1' THEN
        RETURN;
    END IF;

    SELECT COALESCE((SELECT enforce_recording FROM guac_ui_security_policy WHERE id = 1), TRUE)
    INTO v_enforce;
    IF NOT v_enforce THEN
        RETURN;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM guacamole_connection WHERE connection_id = p_conn_id) THEN
        RETURN;
    END IF;

    PERFORM set_config('guac.in_recording_trigger', '1', true);

    INSERT INTO guacamole_connection_parameter (connection_id, parameter_name, parameter_value)
    VALUES
        (p_conn_id, 'recording-path', '${HISTORY_PATH}/${HISTORY_UUID}'),
        (p_conn_id, 'recording-name', 'recording'),
        (p_conn_id, 'create-recording-path', 'true')
    ON CONFLICT (connection_id, parameter_name) DO UPDATE
        SET parameter_value = EXCLUDED.parameter_value
        WHERE guacamole_connection_parameter.parameter_value IS DISTINCT FROM EXCLUDED.parameter_value;

    DELETE FROM guacamole_connection_parameter
    WHERE connection_id = p_conn_id
      AND parameter_name IN ('recording-exclude-output', 'recording-exclude-mouse');

    PERFORM set_config('guac.in_recording_trigger', '0', true);
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION guac_ui_trg_conn_recording()
RETURNS TRIGGER AS $$
BEGIN
    PERFORM guac_ui_enforce_recording_for_conn(NEW.connection_id);
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION guac_ui_trg_param_recording()
RETURNS TRIGGER AS $$
BEGIN
    PERFORM guac_ui_enforce_recording_for_conn(COALESCE(NEW.connection_id, OLD.connection_id));
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DO $$
DECLARE
    v_conn_id INTEGER;
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'guacamole_connection'
    ) THEN
        FOR v_conn_id IN SELECT connection_id FROM guacamole_connection LOOP
            PERFORM guac_ui_enforce_recording_for_conn(v_conn_id);
        END LOOP;

        DROP TRIGGER IF EXISTS trg_enforce_guac_conn_recording ON guacamole_connection;
        CREATE TRIGGER trg_enforce_guac_conn_recording
            AFTER INSERT ON guacamole_connection
            FOR EACH ROW
            EXECUTE FUNCTION guac_ui_trg_conn_recording();

        DROP TRIGGER IF EXISTS trg_enforce_guac_recording_params ON guacamole_connection_parameter;
        CREATE CONSTRAINT TRIGGER trg_enforce_guac_recording_params
            AFTER INSERT OR UPDATE OR DELETE ON guacamole_connection_parameter
            DEFERRABLE INITIALLY DEFERRED
            FOR EACH ROW
            EXECUTE FUNCTION guac_ui_trg_param_recording();
    END IF;
END $$;
