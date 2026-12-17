import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

// The dev server proxies /custom-api, /api, /websocket-tunnel, and /tunnel
// through the Rust Bastion Gateway (custom-api) so server-side enforcement
// works identically to nginx in production.
//   CUSTOM_API_URL=http://localhost:8080 npm run dev
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const customApiTarget = (env.CUSTOM_API_URL || 'http://localhost:8080').replace(/\/$/, '')
  const directGuac = env.DIRECT_GUACAMOLE_PROXY === 'true'
  const target = (env.GUACAMOLE_URL || 'http://localhost:8081/guacamole').replace(/\/$/, '')
  const upstream = new URL(target)
  const prefix = upstream.pathname.replace(/\/$/, '')

  const directProxyEntry = (ws = false) => ({
    target: upstream.origin,
    changeOrigin: true,
    ws,
    rewrite: (path: string) => prefix + path,
  })

  const gatewayProxyEntry = (ws = false) => ({
    target: customApiTarget,
    changeOrigin: true,
    ws,
  })

  const proxy = {
    '/custom-api': gatewayProxyEntry(),
    '/api': directGuac ? directProxyEntry() : gatewayProxyEntry(),
    '/websocket-tunnel': directGuac ? directProxyEntry(true) : gatewayProxyEntry(true),
    '/tunnel': directGuac ? directProxyEntry() : gatewayProxyEntry(),
  }

  return {
    plugins: [react(), tailwindcss()],
    server: {
      host: true,
      port: 5173,
      proxy,
    },
    preview: {
      proxy,
    },
    build: {
      sourcemap: mode !== 'production',
      rollupOptions: {
        output: {
          manualChunks(id: string) {
            if (id.includes('guacamole-common-js')) return 'guacamole'
            if (id.includes('node_modules')) return 'vendor'
          },
        },
      },
    },
  }
})
