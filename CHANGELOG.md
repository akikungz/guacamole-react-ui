# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.1.0] - 2026-12-25

Enterprise RBAC release unifying Apache Guacamole system permissions under custom Bastion roles, plus private CA PKI, managed group reconciliation, LDAP paging, configurable proxy CIDRs, and Prometheus metrics.

### Added
- **Enterprise Custom RBAC Roles** (`backend/migrations/0015_enterprise_rbac_roles.sql`, `backend/src/rbac.rs`, `backend/src/routes/roles.rs`, `frontend/src/pages/settings/RolesTab.tsx`, `frontend/src/lib/rbac.ts`): Added 6 built-in Bastion roles (`auditor`, `soc-analyst`, `soc-operator`, `vault-operator`, `security-admin`, `identity-admin`), custom user-defined roles, direct user/group role assignments, fine-grained permission extractors across all Bastion routes, and aligned UI visibility (sidebar, profile dropdown, `CommandPalette`, `CredentialsTab`, `TemplatesTab`, and `SettingsPage`).
- **Unified Guacamole System + Bastion RBAC** (`backend/migrations/0016_unified_system_rbac.sql`): Added 2 built-in roles (`system-admin` with all 20 permissions and `connection-admin`), atomic PostgreSQL projection from `guac_ui_roles` into `guacamole_system_permission` tracked via `guac_ui_managed_system_permissions`, Privilege Escalation Guard (`403`), Last-Admin Anti-Lockout Guard (`400`), automatic projection on IdP/SCIM entity creation, and unified **Roles & System Permissions** panels in `ManageUserPage` and `ManageUserGroupPage`.
- **Enterprise Private CA / PKI Support** (`backend/src/tls.rs`): Added WebPKI + OS native root certificates (`rustls-native-certs 0.8`), global `CUSTOM_CA_CERT_PATH`, and per-provider / per-sink `caCertPem` fields for OIDC, LDAP/LDAPS, Webhook SIEM sinks, and Syslog-over-TLS.
- **IdP/AD Managed Group Membership Reconciliation** (`guac_ui_managed_group_memberships`): Automatically reconciles group additions and removals from OIDC, SAML 2.0, and LDAP without revoking locally assigned groups.
- **LDAP Paged Search**: Enabled `ldap3::adapters::PagedResults` (page size `500`, cap `10,000`) for large Active Directory directories (>1,000 objects).
- **Configurable Trusted Reverse Proxy CIDRs**: Added `TRUSTED_PROXY_CIDRS` generated at startup into `/tmp/trusted_proxies.conf` by `frontend/nginx/15-trusted-proxies.sh` under non-root `uid=101` (supports `none` for direct-LAN deployments).
- **Prometheus Metrics & DB Pool Tuning**: Added `GET /custom-api/metrics` (`backend/src/metrics.rs`, text exposition `0.0.4`, secured by `METRICS_BEARER_TOKEN` SHA-256 constant-time comparison or `audit.read` token) and `DB_MAX_CONNECTIONS` (clamped `2..=100`).

### Deprecated
- `guac_ui_security_policy.auditor_groups` and `guac_ui_security_policy.soc_operator_groups` (and the legacy arrays in `PUT /custom-api/security-policy`): Automatically backfilled once by migration `0015` into `guac_ui_role_assignments` (`role-auditor` and `role-soc-operator`) and no longer evaluated at runtime. Manage all role assignments via **Settings → Roles** (`/custom-api/roles`). Columns remain in PostgreSQL for zero-downtime rolling-upgrade compatibility.

### Upgrade & Migration Notes (`v1.0.x` → `v1.1.0`)
- **Back up PostgreSQL before upgrading** (CNPG snapshot or `pg_dump`). Migrations `0015` and `0016` are strictly additive, idempotent, and zero-downtime safe during Kubernetes rolling updates, and automatically backfill legacy `auditor_groups`/`soc_operator_groups` and existing Guacamole `ADMINISTER` holders into `role-system-admin`.
- **Forward-only migrations / Rollback policy**: Because SQLx enforces strict migration history matching (`ignore_missing = false`), downgrading `custom-api` back to `v1.0.x` after migrations `0015`–`0016` run will fail on startup with `MigrateError::VersionMissing(15)`. Rolling back to `v1.0.x` requires restoring PostgreSQL from a pre-upgrade backup or PITR snapshot.

### CI & Automation
- Skipped Docker image builds on pull requests in `.github/workflows/docker-publish.yml` (PRs run lint and unit tests only; Docker builds run on `dev` pushes, `v*.*.*` release tags, and manual `workflow_dispatch`).

### Changed
- Bumped package versions to `1.1.0` (`backend/Cargo.toml`, `backend/Cargo.lock`, `frontend/package.json`, `frontend/package-lock.json`) and updated pinned release image tags in `k8s/overlays/prod/kustomization.yaml`, `k8s/overlays/ha/kustomization.yaml`, `.env.example`, and `docs/DEPLOYMENT-GUIDE.md` from `1.0.1` to `1.1.0`.

## [1.0.1] - 2026-12-24

Security patch release resolving all GitHub Code Scanning (CodeQL) and Dependabot alerts.

### Security Fixes (CodeQL — 18 alerts resolved, 0 open)
- Replaced manual `serde_json::from_slice(&body)` parsing in all 6 SCIM 2.0 handlers (`create_user`, `replace_user`, `patch_user`, `create_group`, `replace_group`, `patch_group`) in `backend/src/routes/scim.rs` with typed Axum `Result<Json<T>, JsonRejection>` extractors (`ScimUserPayload`, `ScimGroupPayload`, `ScimPatchPayload`, enforcing max 200 PatchOp operations and using a `Vec`-backed salt in `make_random_password_pair`).
- Simplified `derive_vault_key` in `backend/src/config.rs` to `Sha256::digest(material.as_bytes()).into()` (identical 32-byte key derivation).
- Replaced manual UUID nonce construction in `encrypt_secret` (`backend/src/routes/credentials.rs`) with `Aes256Gcm::generate_nonce(&mut OsRng)` (preserving the `enc:v1:` format) and replaced static unit test keys with dynamically generated `Sha256(Uuid::new_v4())` keys.
- Validated OIDC `jwks_uri` through `validate_outbound_url` (SSRF guard) and enforced HTTPS (unless `ALLOW_UNSAFE_OUTBOUND_URLS=true`) in `backend/src/routes/identity.rs`.
- Replaced `Vec::with_capacity(items.len())` with `Vec::new()` in `import_templates` (`backend/src/routes/templates.rs`), keeping the 200-item upper bound.
- Removed `localStorage` persistence and `storage` event listeners from `frontend/src/lib/connectionTemplates.ts` (keeping in-memory state backed by PostgreSQL) and applied `stripSecretParams` in fallback paths.
- Added least-privilege `permissions: contents: read` at workflow and job levels in `.github/workflows/docker-publish.yml`.

### Dependency Security Updates (Dependabot — 9 alerts resolved, 0 open)
- Upgraded `ldap3` from `0.11` to `0.12.1` (`tls-rustls-ring`), removing vulnerable transitive crates `ring 0.16.20`, `rustls 0.21.12`, `tokio-rustls 0.24.1`, and `rustls-webpki 0.101.7`.
- Upgraded `sqlx` from `0.8` to `0.9.1`, removing `rsa 0.9.10` (Marvin Attack) from `backend/Cargo.lock`.
- Upgraded `jsonwebtoken` from `9.3.1` to `10.4.0`.

### CI & Automation
- Added path filters (`frontend/**`, `backend/**`, `.github/workflows/docker-publish.yml`) and a `Detect Changed Components` dynamic matrix in `.github/workflows/docker-publish.yml` so docs/K8s/Compose-only commits are skipped, PRs skip Docker builds unless Dockerfiles/nginx change, `dev` publishes `:dev` only for changed components, and `main` runs fast verification only (release tags publish matched images + `:latest`).
- Configured weekly grouped Dependabot updates targeting `dev` in `.github/dependabot.yml` (`npm`, `cargo`, `github-actions`).

### Changed
- Bumped package versions to `1.0.1` (`backend/Cargo.toml`, `frontend/package.json`) and updated pinned release image tags in `k8s/overlays/prod/kustomization.yaml`, `k8s/overlays/ha/kustomization.yaml`, `.env.example`, and `docs/DEPLOYMENT-GUIDE.md` from `1.0.0` to `1.0.1`.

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
