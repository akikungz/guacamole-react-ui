# Guacamole React UI (Enterprise Bastion)

[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)

A full-featured **React 18 + TypeScript** enterprise bastion frontend and **Rust Bastion Enforcement & Audit Gateway** replacing Apache Guacamole's legacy AngularJS web interface. All REST API calls (`/api/*`), WebSocket/HTTP tunnels (`/websocket-tunnel`, `/tunnel`), and bastion customizations (`/custom-api/*`) are routed through `custom-api`, while Apache Guacamole itself remains isolated on internal Docker networks (legacy `/guacamole` returns `404`).

## Screenshots

![Enterprise Login](docs/screenshots/login.png)

| Access Justification Gate | Live SSH Session & Watermark |
| --- | --- |
| ![Access Justification Gate](docs/screenshots/justification-gate.png) | ![Live SSH Session](docs/screenshots/live-ssh-session.png) |

| Live Desktop Session & Watermark | Active Sessions (SOC View) |
| --- | --- |
| ![Live Desktop Session](docs/screenshots/live-desktop-watermark.png) | ![Active Sessions SOC](docs/screenshots/active-sessions-soc.png) |

| Session Recording Playback | Tamper-Evident Audit Log (SHA-256 Chain) |
| --- | --- |
| ![Session Recording Playback](docs/screenshots/recording-playback.png) | ![Audit Log Verified](docs/screenshots/audit-log-verified.png) |

## Features (Enterprise Bastion & Official Parity)

- **Authentication & Sharing Links**: Username/password login, multi-step credential prompts (e.g. TOTP / MFA), SSO `REDIRECT` fields, anonymous share-link auto-login (`/?key=...`), cross-tab logout sync, expired-session detection, and self-service password change. Shares the `GUAC_AUTH_TOKEN` storage key with the official UI.
- **Connections Home**: Collapsible organizational groups, directly launchable load-balancing pools, live search (`/` shortcut), protocol filters, active connection badges, and locally/server-synced recent connections with captured canvas thumbnails (configurable in Preferences).
- **Full Remote Client (`guacamole-common-js`)**:
  - Chained `WebSocketTunnel` → `HTTPTunnel` automatic fallback enforced through `custom-api` access grants and in-flight idle timers.
  - **Multi-session tiling** (`/client/id1.id2...` + in-drawer "Tile another…" picker) with click-to-focus tiles.
  - **Session sharing** via tunnel sharing profiles (`getSharingProfiles` / `getSharingCredentials`) with one-click share URL copy.
  - Responsive display with auto-fit, 100%, zoom +/-, fullscreen, and debounced remote resize (`client.sendSize`).
  - Full mouse (with remote cursor), hardware keyboard (`Ctrl+Alt+Shift` toggles the control drawer), **On-Screen Keyboard** (`Guacamole.OnScreenKeyboard` with all 7 official layouts), **Text / IME Input Bar** for mobile & CJK input, touchpad/touchscreen emulation, and native multi-touch support.
  - Bidirectional clipboard sync (browser clipboard + live drawer editor).
  - Drag-and-drop file uploads anywhere on the display (4 MiB chunked HTTP streaming), automatic stream downloads, and an interactive SFTP / RDP drive file browser.
  - Live editable connection parameters (`onargv`), interactive `onrequired` credential prompts, quick key shortcuts (`Ctrl+Alt+Del`, `Esc`, `Tab`, `Alt+Tab`, `Ctrl+C`, `Ctrl+V`, `Ctrl+L`, `Super`), joined-users indicator, unstable-tunnel badge, and automatic reconnect countdown for recoverable errors.
- **Enterprise Workspace & Role-Based Navigation**: Neutral Minimal Slate theme (Dark & Light modes), persistent collapsible left sidebar + top utility bar with breadcrumbs, global **Quick Connect (`Ctrl+K` / `⌘K`)** command palette, per-user **Pinned / Favorite Targets**, **Open in New Tab**, split-screen enterprise login, and strict role separation between System Admins and standard client users.
- **Bastion Security, Watermarking & Governance**:
  - Tamper-resistant dual-tone diagonal watermark overlay (`{username}`, `{connection}`, `{timestamp}`, `{protocol}`, classification label).
  - **Server-enforced Idle Session Timeout** (in-flight WebSocket/HTTP tunnel activity inspection) with 60s countdown warning.
  - **Pre-Session Access Justification / Ticket ID Gate** issuing single-use/time-bounded access grants (`guac_ui_access_grants`).
  - **Tamper-Evident Governance Audit Log** (`/settings/:ds/audit`) with PostgreSQL append-only triggers + SHA-256 hash chain verification (`/custom-api/audit/verify`), CSV export, configurable retention window (`90–3650d`), and UI-managed **Log Forwarding & SIEM Sinks** (Webhook JSON + HMAC-SHA256, Syslog UDP/TCP in RFC 5424 / JSON / CEF with event filters, Test Send & delivery stats).
  - **Mandatory Auto-Recording & Retention** (`${HISTORY_PATH}/${HISTORY_UUID}`): Enforced server-side on all connections and hidden from connection forms, with live `/record` disk health monitoring and scheduled/manual auto-purge retention (`recording_retention_days`).
- **Shared Accounts Vault**: Central **AES-256-GCM** encrypted credential vault (`/settings/:ds/credentials`, backed by `CREDENTIAL_VAULT_KEY`) for reusable SSH passwords/private keys and RDP/VNC/Telnet password credentials. Secrets are resolved and injected server-side by the Rust gateway and redacted from downstream API responses, with live synchronization across linked connections when rotated. An amber Admin UI banner warns if `CREDENTIAL_VAULT_KEY` is not explicitly set.
- **UI-Controlled Protocol Policy**: Toggle which protocols (`ssh`, `rdp`, `vnc`, `telnet`, `kubernetes`) are allowed directly from **Settings → Security** (defaults to `ssh` & `rdp`, enforced in both UI and Rust gateway across all replicas via PostgreSQL `LISTEN/NOTIFY`).
- **Settings & Administration (`/settings`)**:
  - **Security & Governance** (`/settings/security`, Admin): Live dark/light session watermark preview, dynamic variables, opacity/density/angle/size controls, idle timeout, access justification toggle, **Allowed Protocols** toggles, **Audit Log Retention** (`90–3650d`), **RBAC Role Groups** (`auditorGroups`, `socOperatorGroups`), and **Enforce SSO for non-admins**.
  - **Identity & SSO** (`/settings/identity`, Admin): Vendor-neutral open standards only — **OpenID Connect (OIDC)** (Authorization Code + PKCE S256), **SAML 2.0 Service Provider** (cryptographic XML-DSig verification + SP Metadata XML), **LDAP / Active Directory** (live login + scheduled auto-sync), and **SCIM 2.0 Server** (`RFC 7643/7644` `/custom-api/scim/v2` for universal pre-sync & instant offboarding) — zero container env vars or restarts required.
  - **Branding & Theme** (`/settings/branding`, Admin): Custom logo, org identity, login banner, accent color presets (with WCAG-adaptive button contrast), and neutral/tinted surface palette.
  - **Preferences**: 15 display languages (official Guacamole translation bundles), IANA timezone selector, recent connections toggle & max count, default input method & OSK layout, default touch emulation mode, and password change.
  - **Active Sessions** (`/sessions`): Auto-refreshing live view of open sessions with KPI summary, elapsed timers, Join (when connectable), and individual or bulk Disconnect (with mandatory audit reason).
  - **History**: Searchable, sortable, paginated global connection history with **CSV export** and **Session Recording playback** (with `AUDIT PLAYBACK` watermark).
  - **Users & User Groups Management**: Full CRUD + Clone for users and user groups, schema-driven user/group attributes, group memberships, system permissions, and searchable connection/group/sharing-profile access trees.

## Project Structure

```text
.
├── frontend/               # React 18 + TypeScript SPA, Vite config, Dockerfile & nginx template
├── backend/                # Rust (Axum + SQLx) Bastion Gateway, migrations & Dockerfile
├── docker/                 # Core Postgres seed/init SQL & optional demo VNC target
├── k8s/                    # Kustomize manifests (base/, overlays/dev/, overlays/prod/, overlays/ha/)
├── docs/                   # Hands-on deployment guide, screenshots & optional integrations (docs/integrations/)
└── docker-compose*.yml     # Core 4-service stack (ui, custom-api, guacamole+guacd, postgres)
```

## Rust Bastion Gateway & Customization API (`backend/`)

Both security enforcement (API/tunnel gateway + AES-256-GCM Shared Accounts vault + append-only audit chain) and customizations (organization branding, connection templates, preferences, recents, favorites) run in a **Rust (Axum + SQLx + PostgreSQL)** service at `custom-api`:

### PostgreSQL Tables (auto-migrated on startup)

- `guac_ui_branding` — singleton org branding, logo, accent color, theme mode (`dark` / `light` / `system`), surface tint, login notice, and footer.
- `guac_ui_security_policy` — singleton org session watermark, idle timeout, access justification gate, and mandatory recording policy.
- `guac_ui_templates` — shared reusable connection templates (`JSONB` parameters & attributes).
- `guac_ui_user_preferences` — per-user language, timezone, recent-connections cap, input method, OSK layout, and touch mode.
- `guac_ui_recent_connections` — per-user recent connection history and display thumbnails (capped at 20 per user).
- `guac_ui_favorites` — per-user pinned / favorite connections synced across devices.
- `guac_ui_audit_events` — append-only SHA-256 hash-chained governance audit trail (`prev_hash` / `event_hash`, PostgreSQL immutability trigger).
- `guac_ui_access_grants` — short-lived, tunnel-bound session access justification grants.
- `guac_ui_credentials` — AES-256-GCM encrypted Shared Accounts vault entries (passwords, SSH private keys, passphrases).
- `guac_ui_connection_credentials` — live bindings between Guacamole connections and Shared Account vault IDs.
- `guac_ui_identity_providers` — UI-managed OIDC, SAML 2.0, and LDAP/AD provider configs with AES-256-GCM encrypted secrets, auto-sync schedule, and sync status.
- `guac_ui_saml_requests` — short-lived SAML `AuthnRequest` replay-protection table (`InResponseTo`).
- `guac_ui_scim_tokens` & `guac_ui_scim_mappings` — SHA-256 hashed SCIM 2.0 bearer tokens and external ID mappings for universal push provisioning.
- `guac_ui_log_sinks` — UI-managed webhook & syslog (UDP/TCP, RFC 5424/JSON/CEF) SIEM forwarding sinks with event filters, encrypted secrets, and delivery counters.
- `guac_ui_oidc_states` & `guac_ui_oidc_tickets` — short-lived HA-safe PKCE/state and encrypted one-time login handoff tables for OIDC SSO.

### Endpoints (`/custom-api/*` & Gateway Routes)

- `GET /custom-api/health` — health + database check (public)
- `GET /custom-api/me/capabilities` — authenticated caller summary (`isAdmin`, `canManageTemplates`)
- `GET /custom-api/branding` — current organization branding (public, used on `/login`)
- `PUT /custom-api/branding`, `DELETE /custom-api/branding` — update or reset branding (Guacamole `ADMINISTER` token required)
- `GET /custom-api/security-policy` — current org watermark & security policy (authenticated)
- `PUT /custom-api/security-policy`, `DELETE /custom-api/security-policy` — update or reset security policy (`ADMINISTER` token required)
- `GET /custom-api/templates`, `GET /custom-api/templates/:id` — list/get shared templates (authenticated)
- `POST /custom-api/templates`, `PUT /custom-api/templates/:id`, `DELETE /custom-api/templates/:id`, `POST /custom-api/templates/import` — manage templates (`ADMINISTER` or `CREATE_CONNECTION`)
- `GET /custom-api/credentials`, `GET /custom-api/credentials/bindings`, `POST /custom-api/credentials`, `PUT /custom-api/credentials/:id`, `DELETE /custom-api/credentials/:id` — Shared Accounts vault management (`ADMINISTER` or `CREATE_CONNECTION`; raw secrets never returned to clients)
- `GET /custom-api/preferences`, `PUT /custom-api/preferences` — per-user synced preferences
- `GET /custom-api/recent`, `PUT /custom-api/recent`, `DELETE /custom-api/recent/*key` — per-user synced recents
- `GET /custom-api/favorites`, `PUT /custom-api/favorites`, `DELETE /custom-api/favorites/*key` — per-user synced pinned targets
- `GET /custom-api/audit/events`, `GET /custom-api/audit/verify`, `GET /custom-api/audit/export.csv`, `POST /custom-api/audit/session-access` — tamper-evident audit log, hash-chain verification, CSV export, and pre-session access grants
- `POST /custom-api/sessions/keepalive` — explicit session idle-timer keepalive heartbeat
- `GET /custom-api/auth/providers`, `GET /custom-api/auth/oidc/:id/{login,callback}`, `POST /custom-api/auth/oidc/exchange`, `GET /custom-api/auth/saml/:id/{metadata,login}`, `POST /custom-api/auth/saml/:id/acs` — public OIDC PKCE & SAML 2.0 SP SSO endpoints
- `GET/POST /custom-api/scim/tokens`, `PUT/DELETE /custom-api/scim/tokens/:id` — SCIM 2.0 bearer token management (`ADMINISTER` required)
- `GET /custom-api/scim/v2/{ServiceProviderConfig,ResourceTypes,Schemas}`, `GET/POST /custom-api/scim/v2/{Users,Groups}`, `GET/PUT/PATCH/DELETE /custom-api/scim/v2/{Users,Groups}/:id` — RFC 7643/7644 SCIM 2.0 server endpoints (Bearer token auth)
- `GET/POST /custom-api/log-sinks`, `PUT/DELETE /custom-api/log-sinks/:id`, `POST /custom-api/log-sinks/:id/test` — UI-managed SIEM / log forwarding sink management & test delivery (`ADMINISTER` required)
- `GET /custom-api/identity/status`, `GET/POST/PUT/DELETE /custom-api/identity/providers`, `POST /custom-api/identity/providers/:id/test`, `POST /custom-api/identity/providers/:id/sync` — Identity provider testing & directory sync (`ADMINISTER` required)
- `GET /custom-api/storage/recordings`, `POST /custom-api/storage/recordings/purge` — recording volume disk health, footprint & expired session recording cleanup (`Auditor` / `ADMINISTER`)
- `/api/*`, `/websocket-tunnel`, `/tunnel` — hardened Guacamole REST & tunnel proxies enforcing access grants, idle timeouts, mandatory recording, protocol restrictions, and Shared Account secret injection/redaction

Authentication validates the caller's existing `Guacamole-Token` header directly against Guacamole (`/api/tokens` + `effectivePermissions`) with a short in-memory TTL cache.

## Tech Stack

- **Frontend**: **Vite** + **React 18** + **TypeScript**, **React Router v7**, **TanStack Query v5**, **Tailwind CSS v4**, **guacamole-common-js 1.6**
- **Bastion Gateway & Companion API**: **Rust**, **Axum 0.8**, **SQLx 0.8** (PostgreSQL), **AES-GCM**, **Reqwest** (rustls)

## Quick Start (End-to-End Docker Stack)

> For full pre-deployment checklists, step-by-step instructions across all 5 deployment modes (Docker Compose Build/GHCR, Kubernetes Dev/Prod/HA), Day-1 Admin UI setup, and user/connection capacity sizing, see [`docs/DEPLOYMENT-GUIDE.md`](docs/DEPLOYMENT-GUIDE.md).

The included `docker-compose.yml` spins up PostgreSQL (auto-initialized), `guacd` (non-root `1001:1001` recordings), Apache Guacamole 1.6.0 (internal networks only), the Rust `custom-api` bastion gateway, and the React UI behind nginx (`:8080`):

```bash
cp .env.example .env   # set POSTGRES_PASSWORD and CREDENTIAL_VAULT_KEY
docker compose up -d --build
```

Optional demo targets (`ssh-target`, `vnc-target`) and seed users (`SEED_DEMO_DATA=true`) are gated behind the `demo` Compose profile:

```bash
SEED_DEMO_DATA=true docker compose --profile demo up -d --build
```

- **Bastion UI & API Gateway**: `http://localhost:8080`
- **Health Check**: `http://localhost:8080/custom-api/health`
- **Default initial admin login** (change password immediately after first login): `guacadmin` / `guacadmin`

## Standalone Development

Run against any existing Guacamole + Rust Bastion Gateway stack (`CUSTOM_API_URL`, e.g. `http://localhost:8080`):

```bash
cd frontend
npm install
CUSTOM_API_URL=http://localhost:8080 npm run dev
```

Vite proxies `/api`, `/custom-api`, `/websocket-tunnel`, and `/tunnel` through `CUSTOM_API_URL` so everything runs same-origin.

### Pre-Built Images via GitHub Container Registry (GHCR)

Pushing changes under `frontend/` or `backend/` to `dev` publishes `:dev` images for the changed component(s). Pushing a release tag (`v*.*.*`) verifies and publishes both images to GHCR via [`.github/workflows/docker-publish.yml`](.github/workflows/docker-publish.yml) (updating `:latest` only on stable SemVer tags):

- `ghcr.io/akikungz/guacamole-react-ui:latest`
- `ghcr.io/akikungz/guacamole-react-ui-custom-api:latest`

Run directly from pre-built GHCR images without building locally:

```bash
docker compose -f docker-compose.ghcr.yml pull
docker compose -f docker-compose.ghcr.yml up -d
```

### Deploying on CasaOS

Use [`docker-compose.casaos.yml`](docker-compose.casaos.yml) (includes `x-casaos` metadata and `/DATA/AppData/guacamole-react-ui/` persistent mounts for PostgreSQL & session recordings):

1. Open **CasaOS → App Store → Install a customized app → Import**
2. Paste or upload `docker-compose.casaos.yml`
3. Update `POSTGRES_PASSWORD` / `POSTGRESQL_PASSWORD` consistently across `postgres`, `guacamole`, and `custom-api`, and set a strong `CREDENTIAL_VAULT_KEY` on `custom-api`
4. Click **Install** — CasaOS creates a dashboard tile on port `8080` (default admin: `guacadmin` / `guacadmin`)

### Deploying on Kubernetes (Kustomize)

A starter pack with `base/`, `overlays/dev/` (NodePort `:30080`, RWO storage), `overlays/prod/` (Ingress/TLS, NetworkPolicies, optional OIDC patch), and `overlays/ha/` (CloudNativePG 3-instance Postgres HA + Guacamole Hot Active-Standby + multi-replica `custom-api`) is available under [`k8s/`](k8s/README.md):

```bash
kubectl apply -k k8s/overlays/dev
```

See [`k8s/HA-FAILOVER-TUNING.md`](k8s/HA-FAILOVER-TUNING.md) for failover tuning & measured 3-node benchmarks, and [`k8s/OPERATIONS.md`](k8s/OPERATIONS.md) for production backups (PITR), secret rotation, upgrades, and troubleshooting.

## Scripts

Run frontend commands inside `frontend/`:

```bash
cd frontend
npm run dev       # Start Vite dev server proxying through custom-api
npm run build     # Type-check (tsc -b) and build production bundle
npm run lint      # Run ESLint
npm test          # Run Vitest unit tests
npm run preview   # Preview production build with proxy
```

Run backend unit tests inside `backend/`:

```bash
cd backend
cargo test        # Run Rust unit tests
```

## License & Governance

This project is licensed under the [Apache License, Version 2.0](LICENSE). See [NOTICE](NOTICE) for copyright and upstream Apache Guacamole attributions.

- [CHANGELOG.md](CHANGELOG.md) — Release history and upgrade highlights
- [CONTRIBUTING.md](CONTRIBUTING.md) — Branching model, local checks, and PR guidelines
- [SECURITY.md](SECURITY.md) — Supported versions and private vulnerability reporting
