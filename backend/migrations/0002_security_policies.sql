-- Organization-wide security & session watermark policy (singleton row id = 1).

CREATE TABLE IF NOT EXISTS guac_ui_security_policy (
    id                       SMALLINT     PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    watermark_enabled        BOOLEAN      NOT NULL DEFAULT TRUE,
    watermark_text           TEXT         NOT NULL DEFAULT '{username} · {connection} · {timestamp}',
    watermark_subtext        TEXT         NOT NULL DEFAULT 'CONFIDENTIAL',
    watermark_opacity        SMALLINT     NOT NULL DEFAULT 14
                             CHECK (watermark_opacity BETWEEN 4 AND 45),
    watermark_density        VARCHAR(16)  NOT NULL DEFAULT 'medium'
                             CHECK (watermark_density IN ('sparse', 'medium', 'dense')),
    watermark_angle          SMALLINT     NOT NULL DEFAULT -28
                             CHECK (watermark_angle BETWEEN -60 AND 60),
    watermark_font_size      VARCHAR(16)  NOT NULL DEFAULT 'md'
                             CHECK (watermark_font_size IN ('sm', 'md', 'lg')),
    show_recording_indicator BOOLEAN      NOT NULL DEFAULT TRUE,
    enforce_recording        BOOLEAN      NOT NULL DEFAULT TRUE,
    updated_by               TEXT,
    updated_at               TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

INSERT INTO guac_ui_security_policy (id)
VALUES (1)
ON CONFLICT (id) DO NOTHING;
