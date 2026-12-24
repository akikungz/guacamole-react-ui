# Optional Third-Party Integrations & Legacy Overlays

The core Guacamole React UI Bastion stack runs with only **4 core services**:
`ui`, `custom-api`, `guacamole` (+ `guacd`), and `postgres`.

**You do NOT need any overlay in this folder for normal SSO, LDAP, or SIEM forwarding:**
- **OpenID Connect (OIDC), SAML 2.0 & LDAP / Active Directory**: Configure directly in **Admin UI → Settings → Identity & SSO** (with live login buttons, PKCE S256, XML-DSig verification, SP Metadata XML, JIT provisioning, and LDAP scheduled auto-sync).
- **SCIM 2.0 Provisioning (`RFC 7643 / 7644`)**: Configure directly in **Admin UI → Settings → Identity & SSO → SCIM 2.0 Provisioning** (`/custom-api/scim/v2` with Bearer tokens for universal pre-provisioning and instant offboarding across any IdP).
- **SIEM / Log Forwarding (Webhook, Syslog UDP/TCP, RFC 5424, JSON, CEF)**: Configure directly in **Admin UI → Settings → Audit Log → Log Forwarding & SIEM** (with event filters, HMAC signing, Test Send, and delivery stats).
- **Allowed Protocols, Audit Retention, RBAC Role Groups & SSO Enforcement**: Configure directly in **Admin UI → Settings → Security**.

This directory holds optional companion artifacts if you want to spin up external test services or use legacy Guacamole container env overlays:

- [`wazuh/`](wazuh/) — Custom Wazuh decoders & rules XML plus an optional `docker-compose.wazuh.yml` overlay to run a local Wazuh Manager.
- [`authentik/`](authentik/) — Ready-to-import Authentik blueprint YAML plus an optional `docker-compose.authentik.yml` overlay to run a local Authentik instance.
- [`legacy-env-overlays/`](legacy-env-overlays/) — Deprecated `docker-compose.ldap.yml` and `docker-compose.oidc.yml` overlays for deployments that still prefer configuring Guacamole's built-in Java extensions via container env vars instead of the Admin UI.
