# Optional Third-Party Integrations & Legacy Overlays

The core Guacamole React UI Bastion stack runs with only **4 core services**:
`ui`, `custom-api`, `guacamole` (+ `guacd`), and `postgres`.

**You do NOT need any overlay in this folder for normal SSO, LDAP, or SIEM forwarding:**
- **LDAP / Active Directory, Authentik API & OpenID Connect (OIDC)**: Configure directly in **Admin UI → Settings → Identity & SSO** (with live login buttons, PKCE S256, JIT provisioning, and scheduled auto-sync).
- **SIEM / Log Forwarding (Webhook, Syslog UDP/TCP, RFC 5424, JSON, CEF)**: Configure directly in **Admin UI → Settings → Audit Log → Log Forwarding & SIEM** (with event filters, HMAC signing, Test Send, and delivery stats).
- **Allowed Protocols, Audit Retention, RBAC Role Groups & SSO Enforcement**: Configure directly in **Admin UI → Settings → Security**.

This directory holds optional companion artifacts if you want to spin up external test services or use legacy Guacamole container env overlays:

- [`wazuh/`](wazuh/) — Custom Wazuh decoders & rules XML plus an optional `docker-compose.wazuh.yml` overlay to run a local Wazuh Manager.
- [`authentik/`](authentik/) — Ready-to-import Authentik blueprint YAML plus an optional `docker-compose.authentik.yml` overlay to run a local Authentik instance.
- [`legacy-env-overlays/`](legacy-env-overlays/) — Deprecated `docker-compose.ldap.yml` and `docker-compose.oidc.yml` overlays for deployments that still prefer configuring Guacamole's built-in Java extensions via container env vars instead of the Admin UI.
