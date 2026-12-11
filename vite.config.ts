import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

// The dev server proxies Guacamole's REST API and tunnels so the SPA can be
// served same-origin, exactly like the nginx container does in production.
//   GUACAMOLE_URL=http://localhost:8081/guacamole npm run dev
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const target = (env.GUACAMOLE_URL || 'http://localhost:8081/guacamole').replace(/\/$/, '')
  const customApiTarget = (env.CUSTOM_API_URL || 'http://localhost:3001').replace(/\/$/, '')
  const upstream = new URL(target)
  const prefix = upstream.pathname.replace(/\/$/, '')

  const proxyEntry = (ws = false) => ({
    target: upstream.origin,
    changeOrigin: true,
    ws,
    rewrite: (path: string) => prefix + path,
  })

  const customApiProxy = {
    target: customApiTarget,
    changeOrigin: true,
  }

  return {
    plugins: [react(), tailwindcss()],
    server: {
      host: true,
      port: 5173,
      proxy: {
        '/api': proxyEntry(),
        '/custom-api': customApiProxy,
        '/websocket-tunnel': proxyEntry(true),
        '/tunnel': proxyEntry(),
      },
    },
    preview: {
      proxy: {
        '/api': proxyEntry(),
        '/custom-api': customApiProxy,
        '/websocket-tunnel': proxyEntry(true),
        '/tunnel': proxyEntry(),
      },
    },
    build: {
      sourcemap: true,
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
