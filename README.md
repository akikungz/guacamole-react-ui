# Guacamole React UI

A modern **React 18 + TypeScript** frontend replacement for Apache Guacamole's legacy AngularJS web interface. It speaks directly to Guacamole's official REST API (`/api/*`) and WebSocket / HTTP tunnels (`/websocket-tunnel`, `/tunnel`) via `guacamole-common-js`.

## Features

- **Authentication**: Username/password login, multi-step credential prompts (e.g. TOTP / MFA), SSO redirect fields, cross-tab logout sync, expired-session detection, and self-service password change. Shares the `GUAC_AUTH_TOKEN` storage key with the official UI.
- **Connections Home**: Collapsible organizational groups, directly launchable load-balancing pools, live search (`/` shortcut), protocol filters, active connection badges, and locally stored recent connections with captured canvas thumbnails.
- **Full Remote Client (`guacamole-common-js`)**:
  - Chained `WebSocketTunnel` → `HTTPTunnel` automatic fallback.
  - Responsive display with auto-fit, 100%, zoom +/-, fullscreen, and debounced remote resize (`client.sendSize`).
  - Full mouse (including remote cursor), keyboard (`Ctrl+Alt+Shift` toggles the control drawer), touchpad / touchscreen emulation, and native multi-touch support.
  - Bidirectional clipboard sync (browser clipboard + live drawer editor).
  - Drag-and-drop file uploads anywhere on the display (4 MiB chunked HTTP streaming), automatic stream downloads, and an interactive SFTP / RDP drive file browser.
  - Quick shortcut keys (`Ctrl+Alt+Del`, `Esc`, `Tab`, `Alt+Tab`, `Ctrl+C`, `Ctrl+V`, `Ctrl+L`, `Super`).
  - Interactive `onrequired` credential prompts, joined-users indicator, unstable-tunnel warning, and automatic reconnect countdown for recoverable protocol errors.
- **Active Sessions**: Auto-refreshing live view of open sessions with elapsed timers, one-click Join (when connectable), and individual or bulk Disconnect.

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

Build and run the UI container, pointing `GUACAMOLE_UPSTREAM` at your Guacamole webapp:

```bash
docker build -t guacamole-react-ui .
docker run -p 8080:80 -e GUACAMOLE_UPSTREAM=http://your-guacamole-host:8080/guacamole guacamole-react-ui
```

Or build static assets (`npm run build` → `dist/`) and serve them behind your own reverse proxy forwarding `/api/`, `/websocket-tunnel`, and `/tunnel` to Guacamole (see `docker/nginx/default.conf.template`).

## Scripts

```bash
npm run dev       # Start Vite dev server with Guacamole proxy
npm run build     # Type-check (tsc -b) and build production bundle
npm run lint      # Run ESLint
npm run preview   # Preview production build with Guacamole proxy
```
