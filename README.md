# Guacamole React UI

A full-featured **React 18 + TypeScript** frontend replacement for Apache Guacamole's legacy AngularJS web interface. It talks directly to Guacamole's official REST API (`/api/*`) and WebSocket / HTTP tunnels (`/websocket-tunnel`, `/tunnel`) via `guacamole-common-js`.

## Features (Full Official Frontend Parity)

- **Authentication & Sharing Links**: Username/password login, multi-step credential prompts (e.g. TOTP / MFA), SSO `REDIRECT` fields, anonymous share-link auto-login (`/?key=...`), cross-tab logout sync, expired-session detection, and self-service password change. Shares the `GUAC_AUTH_TOKEN` storage key with the official UI.
- **Connections Home**: Collapsible organizational groups, directly launchable load-balancing pools, live search (`/` shortcut), protocol filters, active connection badges, and locally stored recent connections with captured canvas thumbnails (configurable in Preferences).
- **Full Remote Client (`guacamole-common-js`)**:
  - Chained `WebSocketTunnel` → `HTTPTunnel` automatic fallback.
  - **Multi-session tiling** (`/client/id1.id2...` + in-drawer "Tile another…" picker) with click-to-focus tiles.
  - **Session sharing** via tunnel sharing profiles (`getSharingProfiles` / `getSharingCredentials`) with one-click share URL copy.
  - Responsive display with auto-fit, 100%, zoom +/-, fullscreen, and debounced remote resize (`client.sendSize`).
  - Full mouse (with remote cursor), hardware keyboard (`Ctrl+Alt+Shift` toggles the control drawer), **On-Screen Keyboard** (`Guacamole.OnScreenKeyboard` with all 7 official layouts), **Text / IME Input Bar** for mobile & CJK input, touchpad/touchscreen emulation, and native multi-touch support.
  - Bidirectional clipboard sync (browser clipboard + live drawer editor).
  - Drag-and-drop file uploads anywhere on the display (4 MiB chunked HTTP streaming), automatic stream downloads, and an interactive SFTP / RDP drive file browser.
  - Live editable connection parameters (`onargv`), interactive `onrequired` credential prompts, quick key shortcuts (`Ctrl+Alt+Del`, `Esc`, `Tab`, `Alt+Tab`, `Ctrl+C`, `Ctrl+V`, `Ctrl+L`, `Super`), joined-users indicator, unstable-tunnel badge, and automatic reconnect countdown for recoverable errors.
- **Enterprise Workspace & Role-Based Navigation**: Neutral Minimal Slate theme (Dark & Light modes), persistent collapsible left sidebar + top utility bar with breadcrumbs, global **Quick Connect (`Ctrl+K` / `⌘K`)** command palette, per-user **Pinned / Favorite Targets**, **Open in New Tab**, split-screen enterprise login, and strict role separation between System Admins and standard client users.
- **Bastion Security, Watermarking & Governance**: Tamper-resistant dual-tone diagonal watermark overlay (`{username}`, `{connection}`, `{timestamp}`, `{protocol}`, classification label), **Idle Session Timeout** with 60s countdown warning, optional **Pre-Session Access Justification / Ticket ID Gate**, **Governance Audit Log** (`/settings/:ds/audit`, CSV export), and mandatory **Auto-Recording** (`${HISTORY_PATH}/${HISTORY_UUID}`) enforced on all connections and hidden from connection forms.
- **Streamlined Connection Management**: Fast 3-step connection setup with visual protocol picker (SSH, RDP, VNC, Kubernetes, Telnet), smart defaults, clipboard DLP & read-only controls, templates, and bulk CSV/JSON import.
- **Settings & Administration (`/settings`)**:
  - **Security & Watermark** (`/settings/security`, Admin): Live dark/light session watermark preview, dynamic variables, opacity/density/angle/size controls, and compliance indicator toggle.
  - **Branding & Theme** (`/settings/branding`, Admin): Custom logo, org identity, login banner, accent color presets (with WCAG-adaptive button contrast), and neutral/tinted surface palette.
  - **Preferences**: 15 display languages (official Guacamole translation bundles), IANA timezone selector, recent connections toggle & max count, default input method & OSK layout, default touch emulation mode, and password change.
  - **Active Sessions** (`/sessions`): Auto-refreshing live view of open sessions with KPI summary, elapsed timers, Join (when connectable), and individual or bulk Disconnect.
  - **History**: Searchable, sortable, paginated global connection history with **CSV export** and **Session Recording playback** (with `AUDIT PLAYBACK` watermark).
  - **Users & User Groups Management**: Full CRUD + Clone for users and user groups, schema-driven user/group attributes, group memberships, system permissions, and searchable connection/group/sharing-profile access trees.

## Companion Rust Customization API (`api-server/`)

Non-Guacamole features (organization branding, shared connection templates, per-user synced preferences, and per-user recent connections) are backed by a lightweight **Rust (Axum + SQLx + PostgreSQL)** service mounted at `/custom-api/*`.

### PostgreSQL Tables (auto-migrated on startup)

- `guac_ui_branding` — singleton org branding, logo, accent color, theme mode (`dark` / `light` / `system`), surface tint, login notice, and footer.
- `guac_ui_security_policy` — singleton org session watermark, idle timeout, access justification gate, and mandatory recording policy.
- `guac_ui_favorites` — per-user pinned / favorite connections synced across devices.
- `guac_ui_audit_events` — governance audit trail (session access reasons/tickets, forced disconnects, policy & branding changes).
- `guac_ui_templates` — shared reusable connection templates (`JSONB` parameters & attributes).
- `guac_ui_user_preferences` — per-user language, timezone, recent-connections cap, input method, OSK layout, and touch mode.
- `guac_ui_recent_connections` — per-user recent connection history and display thumbnails (capped at 20 per user).

### Endpoints

- `GET /custom-api/health` — health + database check (public)
- `GET /custom-api/branding` — current organization branding (public, used on `/login`)
- `PUT /custom-api/branding`, `DELETE /custom-api/branding` — update or reset branding (Guacamole `ADMINISTER` token required)
- `GET /custom-api/security-policy` — current org watermark & security policy (authenticated)
- `PUT /custom-api/security-policy`, `DELETE /custom-api/security-policy` — update or reset security policy (`ADMINISTER` token required)
- `GET /custom-api/templates`, `GET /custom-api/templates/:id` — list/get shared templates (authenticated)
- `POST /custom-api/templates`, `PUT /custom-api/templates/:id`, `DELETE /custom-api/templates/:id`, `POST /custom-api/templates/import` — manage templates (`ADMINISTER` or `CREATE_CONNECTION`)
- `GET /custom-api/preferences`, `PUT /custom-api/preferences` — per-user synced preferences
- `GET /custom-api/recent`, `PUT /custom-api/recent`, `DELETE /custom-api/recent/*key` — per-user synced recents
- `GET /custom-api/favorites`, `PUT /custom-api/favorites`, `DELETE /custom-api/favorites/*key` — per-user synced pinned targets
- `GET /custom-api/audit/events`, `POST /custom-api/audit/events`, `POST /custom-api/audit/session-access` — governance & access justification audit log

Authentication validates the caller's existing `Guacamole-Token` header directly against Guacamole (`/api/tokens` + `effectivePermissions`) with a short in-memory TTL cache. If the Rust API is not running, the frontend falls back cleanly to `localStorage`.

## Tech Stack

- **Frontend**: **Vite** + **React 18** + **TypeScript**, **React Router v6**, **TanStack Query v5**, **Tailwind CSS v4**, **guacamole-common-js 1.6**
- **Companion API**: **Rust**, **Axum 0.8**, **SQLx 0.8** (PostgreSQL), **Reqwest** (rustls)

## Quick Start (End-to-End Docker Stack)

The included `docker-compose.yml` spins up PostgreSQL (auto-initialized and seeded), `guacd`, Apache Guacamole 1.6.0, the Rust `custom-api` service, demo SSH (with SFTP) and VNC X11 desktop targets, and this React UI behind nginx:

```bash
docker compose up -d --build
```

- **New React UI**: `http://localhost:8080`
- **Rust Customization API**: `http://localhost:3001/custom-api/health` (also proxied at `http://localhost:8080/custom-api/`)
- **Legacy Guacamole UI** (for side-by-side comparison): `http://localhost:8081/guacamole/`
- **Demo accounts**: `guacadmin` / `guacadmin` (admin) or `demo` / `demo` (regular user)

## Standalone Development

Run against any existing Guacamole server (and optionally the Rust `custom-api` on port `3001`):

```bash
npm install
GUACAMOLE_URL=http://localhost:8081/guacamole CUSTOM_API_URL=http://localhost:3001 npm run dev
```

Vite proxies `/api`, `/custom-api`, `/websocket-tunnel`, and `/tunnel` so everything runs same-origin.

### Pre-Built Images via GitHub Container Registry (GHCR)

Pushing to `main` or tagging a release (`v*.*.*`) automatically builds and publishes both images to GHCR via [`.github/workflows/docker-publish.yml`](.github/workflows/docker-publish.yml):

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
3. Update `POSTGRES_PASSWORD` / `POSTGRESQL_PASSWORD` consistently across `postgres`, `guacamole`, and `custom-api`
4. Click **Install** — CasaOS creates a dashboard tile on port `8080` (default admin: `guacadmin` / `guacadmin`)

### Deploying against an existing Guacamole server

```bash
docker run -p 8080:80 \
  -e GUACAMOLE_UPSTREAM=http://your-guacamole-host:8080/guacamole \
  -e CUSTOM_API_UPSTREAM=http://your-custom-api-host:3001 \
  ghcr.io/akikungz/guacamole-react-ui:latest
```

## Scripts

```bash
npm run dev       # Start Vite dev server with Guacamole + custom-api proxy
npm run build     # Type-check (tsc -b) and build production bundle
npm run lint      # Run ESLint
npm run preview   # Preview production build with proxy
```
