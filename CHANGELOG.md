# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2026-12-24

First Production GA release of Guacamole React UI (Enterprise Bastion).

### Security Hardening
- Added bounded-memory authentication and SCIM 2.0 rate limiting and lockout (`backend/src/ratelimit.rs`) with `(IP, username)` lockout, IP spray protection, throttled `AUTH_RATE_LIMITED` / `SCIM_RATE_LIMITED` audit events, and Nginx `limit_req_zone` (`frontend/nginx/default.conf.template`).
- Implemented instant user offboarding across HA replicas (`ControlMessage::KillUser`, `cluster::terminate_all_user_sessions`, 65-minute `revoked_tokens` cache, `/api/session/*` token guard, and background `DELETE /api/tokens/{tok}` Tomcat purge) plus `X-Forwarded-For` propagation so `guacamole-auth-ban` never bans gateway Pod IPs.
- Enforced runtime allowed-protocol policy (`ssh`, `rdp`, `vnc`, `telnet`, `kubernetes`) in `authorize_tunnel_connect` and `POST /custom-api/audit/session-access` for both single connections and load-balancing pools.
- Added SAML 2.0 assertion replay protection (`backend/migrations/0014_saml_assertion_replay.sql`), canonical `PUBLIC_BASE_URL` handling, and disabled legacy RSA-SHA1 by default (`ALLOW_LEGACY_SAML_SHA1=false`).
- Added outbound URL SSRF guard (`backend/src/netsec.rs`) blocking loopback, cloud metadata (`169.254.0.0/16`), IPv4-mapped IPv6, and internal bastion services across log sinks, identity providers, OIDC, and SAML.
- Added Syslog over TLS (`transport = "tls"`, port `6514`, `rustls` + `tokio-rustls` + `webpki-roots`) with UI selector in `LogSinksSection`.
- Added Kubernetes egress `NetworkPolicy` manifests (`isolate-ui-egress` and `block-cloud-metadata-egress`) in `k8s/base/networkpolicy.yaml`.
- Added `CREDENTIAL_VAULT_KEY_PREVIOUS` decryption fallback and `guacamole-custom-api reencrypt-vault` CLI for zero-downtime vault key rotation.
- Switched the `ui` container image to non-root `nginxinc/nginx-unprivileged:1.27-alpine` (`uid=101`, port `8080`) and hardened `securityContext` (`allowPrivilegeEscalation: false`, `capabilities.drop: ["ALL"]`) across `ui`, `custom-api`, `guacd`, and `leader-elector`.

### Scalability & Reliability
- Batched `AuditChainVerifier` into 5,000-row cursor chunks to keep memory usage bounded on large audit tables.
- Bounded SIEM forwarding concurrency (`sink_semaphore`, 32 permits) with 3-attempt retry/backoff (`1s` / `3s`).
- Tuned CloudNativePG 3-instance PostgreSQL HA and Guacamole Hot Active-Standby failover with sub-10s switchover/recovery benchmarks documented in `k8s/HA-FAILOVER-TUNING.md`.

### Frontend, Testing & CI
- Upgraded `react-router-dom` from v6 to v7 (`7.18.8`) with zero production `npm audit` vulnerabilities and enforced `npm audit --omit=dev --audit-level=high` in CI.
- Added Vitest unit tests in `frontend/` and resolved all Rust Clippy warnings (`cargo clippy --all-targets -- -D warnings`).
- Fixed CI Trivy image scanning action by pinning verified SSH-signed `aquasecurity/trivy-action` `v0.36.0` by commit SHA (`ed142fd0673e97e23eac54620cfb913e5ce36c25`) and added `org.opencontainers.image.licenses=Apache-2.0` OCI labels.

### Licensing & Governance
- Adopted the Apache License, Version 2.0 and added `LICENSE`, `NOTICE`, `SECURITY.md`, `CONTRIBUTING.md`, and `CHANGELOG.md`.

### Changed
- Bumped package versions to `1.0.0` (`backend/Cargo.toml`, `frontend/package.json`) and updated pinned release image tags in `k8s/overlays/prod/kustomization.yaml`, `k8s/overlays/ha/kustomization.yaml`, `.env.example`, and `docs/DEPLOYMENT-GUIDE.md` from `1.0.0-rc.1` to `1.0.0`.

## [1.0.0-rc.1] - 2026-12-24

Initial release candidate for Enterprise Bastion production readiness testing.

### Added
- React 18 + TypeScript SPA with full `guacamole-common-js` 1.6 parity, multi-session tiling, session sharing, Quick Connect (`Ctrl+K`), favorites, recents, dark/light themes, and 15 languages.
- Rust (Axum + SQLx + PostgreSQL) Bastion Gateway isolating Apache Guacamole on internal networks with mandatory auto-recording, idle session timeouts, access justification gate, and watermark overlays.
- AES-256-GCM Shared Accounts vault with server-side secret injection, API redaction, and live credential sync.
- Vendor-neutral Identity & SSO managed live from the Admin UI: OpenID Connect (PKCE S256), SAML 2.0 SP, LDAP / Active Directory, and SCIM 2.0 server (`RFC 7643/7644`).
- Tamper-evident SHA-256 hash-chained audit log, CSV export, retention window, Auditor/SOC RBAC groups, and UI-managed Webhook/Syslog SIEM sinks.
- Kubernetes Kustomize starter pack (`base/`, `overlays/dev/`, `overlays/prod/`, `overlays/ha/`), HA failover tuning guide, operations runbook, and English hands-on deployment & capacity sizing guide (`docs/DEPLOYMENT-GUIDE.md`).
- Release workflow supporting `dev` and `main` branches with SemVer `latest=auto` tagging (updating `:latest` only on stable `v*.*.*` tags).
