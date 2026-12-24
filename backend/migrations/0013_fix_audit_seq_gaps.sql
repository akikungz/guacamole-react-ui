-- Fix PostgreSQL SEQUENCE WAL failover gaps in guac_ui_audit_events.seq.
-- Because the column DEFAULT nextval(...) executes BEFORE the BEFORE INSERT trigger,
-- PostgreSQL could jump by 32 values after a failover or crash recovery.
-- Drop the column default and assign MAX(seq) + 1 strictly inside the existing advisory lock.

ALTER TABLE guac_ui_audit_events
    ALTER COLUMN seq DROP DEFAULT;

CREATE OR REPLACE FUNCTION guac_ui_audit_chain_insert()
RETURNS TRIGGER AS $$
DECLARE
    v_prev      VARCHAR(64);
    v_ms        BIGINT;
    v_canonical TEXT;
BEGIN
    PERFORM pg_advisory_xact_lock(948271625);

    IF NEW.seq IS NULL THEN
        SELECT COALESCE(MAX(seq), 0) + 1 INTO NEW.seq FROM guac_ui_audit_events;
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
