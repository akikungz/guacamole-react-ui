/**
 * Runtime configuration.
 *
 * By default the UI talks to Guacamole on the same origin it is served from
 * (nginx / the Vite dev server proxy /api, /websocket-tunnel and /tunnel).
 * Set VITE_GUACAMOLE_BASE at build time to point elsewhere, e.g.
 *   VITE_GUACAMOLE_BASE=/guacamole/        (same origin, different path)
 *   VITE_GUACAMOLE_BASE=https://gw.example.com/guacamole/  (requires CORS)
 */
const rawBase: string = import.meta.env.VITE_GUACAMOLE_BASE ?? import.meta.env.BASE_URL ?? '/'

export const GUACAMOLE_BASE = rawBase.endsWith('/') ? rawBase : `${rawBase}/`

/** Absolute or root-relative URL to a Guacamole REST endpoint. */
export function apiUrl(path: string): string {
  return `${GUACAMOLE_BASE}api/${path.replace(/^\//, '')}`
}

/** Absolute or root-relative URL to the companion Rust customization API. */
export function customApiUrl(path: string): string {
  return `${GUACAMOLE_BASE}custom-api/${path.replace(/^\//, '')}`
}

/** WebSocket tunnel URL (ws:// or wss://), resolved against the page origin. */
export function websocketTunnelUrl(): string {
  const url = new URL(`${GUACAMOLE_BASE}websocket-tunnel`, window.location.href)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return url.toString()
}

/** HTTP tunnel URL, used as a fallback when WebSockets are unavailable. */
export function httpTunnelUrl(): string {
  return new URL(`${GUACAMOLE_BASE}tunnel`, window.location.href).toString()
}

/** Seconds before automatically reconnecting after a recoverable error. */
export const RECONNECT_COUNTDOWN_SECONDS = 15

/** How often lists of active sessions refresh, in milliseconds. */
export const ACTIVE_SESSION_REFRESH_MS = 5000
