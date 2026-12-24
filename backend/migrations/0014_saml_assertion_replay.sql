-- Persistent consumed Assertion ID store preventing replay of both SP-initiated
-- and IdP-initiated SAML 2.0 assertions within their NotOnOrAfter validity window.
CREATE TABLE IF NOT EXISTS guac_ui_saml_consumed_assertions (
    assertion_id TEXT        PRIMARY KEY,
    provider_id  TEXT        NOT NULL,
    expires_at   TIMESTAMPTZ NOT NULL,
    consumed_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_guac_ui_saml_consumed_expires
    ON guac_ui_saml_consumed_assertions (expires_at);
