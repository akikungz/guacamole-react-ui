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
- **Settings & Administration (`/settings`)**:
  - **Preferences**: 15 display languages (official Guacamole translation bundles), IANA timezone selector, recent connections toggle & max count, default input method & OSK layout, default touch emulation mode, and password change.
  - **Active Sessions** (`/sessions`): Auto-refreshing live view of open sessions with elapsed timers, Join (when connectable), and individual or bulk Disconnect.
  - **History**: Searchable, sortable, paginated global connection history with **CSV export** and **Session Recording playback**.
  - **Session Recording Player**: Full `Guacamole.SessionRecording` player over `StaticHTTPTunnel` with play/pause, timeline scrubber, and fullscreen.
  - **Connections Management**: Full CRUD + Clone for connections (dynamic schema-driven forms for SSH, VNC, RDP, Telnet, Kubernetes + concurrency/load-balancing/guacd attributes), organizational & balancing connection groups, sharing profiles, and **Bulk Connection Import** (CSV / JSON with preview & duplicate handling).
  - **Users & User Groups Management**: Full CRUD + Clone for users and user groups, schema-driven user/group attributes, group memberships (member users, member groups, parent groups), system permissions, and searchable connection/group/sharing-profile access trees.

## Tech Stack

- **Vite** + **React 18** + **TypeScript**
- **React Router v6**
- **TanStack Query v5**
- **Tailwind CSS v4**
- **guacamole-common-js 1.6**

## Quick Start (End-to-End Docker Stack)

The included `docker-compose.yml` spins up PostgreSQL (auto-initialized and seeded), `guacd`, Apache Guacamole 1.6.0, demo SSH (with SFTP) and VNC X11 desktop targets, and this React UI behind nginx:

```bash
docker compose up -d --build
```

- **New React UI**: `http://localhost:8080`
- **Legacy Guacamole UI** (for side-by-side comparison): `http://localhost:8081/guacamole/`
- **Demo accounts**: `guacadmin` / `guacadmin` (admin) or `demo` / `demo` (regular user)

## Standalone Development

Run against any existing Guacamole server (or the `guacamole` service from `docker-compose.yml` on port `8081`):

```bash
npm install
GUACAMOLE_URL=http://localhost:8081/guacamole npm run dev
```

Vite proxies `/api`, `/websocket-tunnel`, and `/tunnel` to `GUACAMOLE_URL` so everything runs same-origin.

### Deploying against an existing Guacamole server

```bash
docker build -t guacamole-react-ui .
docker run -p 8080:80 -e GUACAMOLE_UPSTREAM=http://your-guacamole-host:8080/guacamole guacamole-react-ui
```

## Scripts

```bash
npm run dev       # Start Vite dev server with Guacamole proxy
npm run build     # Type-check (tsc -b) and build production bundle
npm run lint      # Run ESLint
npm run preview   # Preview production build with Guacamole proxy
```
