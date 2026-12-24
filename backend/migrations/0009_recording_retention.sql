-- Add configurable session recording file retention window (in days) to the
-- organization security policy. 0 = keep recordings indefinitely.

ALTER TABLE guac_ui_security_policy
    ADD COLUMN IF NOT EXISTS recording_retention_days SMALLINT NOT NULL DEFAULT 90
    CHECK (recording_retention_days BETWEEN 0 AND 3650);
