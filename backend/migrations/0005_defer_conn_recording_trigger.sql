-- Make trg_enforce_guac_conn_recording a DEFERRABLE INITIALLY DEFERRED constraint trigger
-- so Guacamole's MyBatis mapper can insert connection parameters right after inserting
-- into guacamole_connection without hitting a duplicate-key conflict prior to COMMIT.

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'guacamole_connection'
    ) THEN
        DROP TRIGGER IF EXISTS trg_enforce_guac_conn_recording ON guacamole_connection;
        CREATE CONSTRAINT TRIGGER trg_enforce_guac_conn_recording
            AFTER INSERT ON guacamole_connection
            DEFERRABLE INITIALLY DEFERRED
            FOR EACH ROW
            EXECUTE FUNCTION guac_ui_trg_conn_recording();
    END IF;
END $$;
