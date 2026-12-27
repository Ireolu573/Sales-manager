import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";
import { componentTagger } from "lovable-tagger";
import { VitePWA } from "vite-plugin-pwa";

// Vercel rewrites these routes to app.html in production. Vite's dev-server
// fallback otherwise returns the marketing index.html, so opening /login or
// /register locally never mounts the React application.
const rewriteAppRoutes = (req: { url?: string }) => {
  const requestUrl = new URL(req.url || '/', 'http://localhost')
  if (/^\/(?:app(?:\/.*)?|login|register|reset-password|owner)$/.test(requestUrl.pathname)) {
    req.url = `/app.html${requestUrl.search}`
  }
}

const appRouteFallback = (): Plugin => ({
  name: 'app-route-fallback',
  configureServer(server) {
    server.middlewares.use((req, _res, next) => {
      rewriteAppRoutes(req)
      next()
    })
  },
  configurePreviewServer(server) {
    server.middlewares.use((req, _res, next) => {
      rewriteAppRoutes(req)
      next()
    })
  },
})

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  server: {
  host: "::",
  port: 8081,
  strictPort: true,
  hmr: {
    overlay: false,
    },
  },
  plugins: [
    react(),
    appRouteFallback(),
    mode === "development" && componentTagger(),
    VitePWA({
      registerType: 'autoUpdate',
      workbox: {
        cleanupOutdatedCaches: true,
        skipWaiting: true,
        clientsClaim: true,
        globPatterns: ['**/*.{js,css,ico,png,svg,woff2,webmanifest}', 'app.html'],
        navigateFallback: '/app.html',
        navigateFallbackAllowlist: [
          /^\/app(?:\/.*)?$/,
          /^\/login$/,
          /^\/register$/,
          /^\/owner$/,
          /^\/reset-password$/,
        ],
        navigateFallbackDenylist: [/^\/$/, /^\/index\.html$/],
      },
      manifest: {
        name: 'AgriLedger',
        short_name: 'AgriLedger',
        description: 'Farm shop sales, stock and customer credit in one place',
        start_url: '/app',
        scope: '/',
        theme_color: '#0F172A',
        icons: [
          {
            src: '/icon-192.png',
            sizes: '192x192',
            type: 'image/png'
          },
          {
            src: '/icon-512.png',
            sizes: '512x512',
            type: 'image/png'
          }
        ]
      }
    })
  ].filter(Boolean),
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
    dedupe: [
      "react",
      "react-dom",
      "react/jsx-runtime",
      "react/jsx-dev-runtime",
      "@tanstack/react-query",
      "@tanstack/query-core"
    ],
  },
  build: {
    chunkSizeWarningLimit: 1000,
    rollupOptions: {
      input: {
        marketing: path.resolve(__dirname, 'index.html'),
        app: path.resolve(__dirname, 'app.html'),
      },
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (id.includes('recharts') || id.includes('d3-')) return 'vendor-charts'
            if (id.includes('xlsx')) return 'vendor-xlsx'
            if (id.includes('jspdf') || id.includes('html2canvas')) return 'vendor-pdf'
            if (id.includes('lucide-react')) return 'vendor-icons'
            if (id.includes('@radix-ui') || id.includes('clsx') || id.includes('tailwind-merge')) return 'vendor-ui'
            if (id.includes('@supabase') || id.includes('@tanstack')) return 'vendor-core'
          }
        }
      }
    }
  }
}));

