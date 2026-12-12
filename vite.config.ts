import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const viteProcessEnvDefine = Object.fromEntries(
    Object.entries(env)
      .filter(([key]) => key.startsWith('VITE_'))
      .map(([key, value]) => [`process.env.${key}`, JSON.stringify(value ?? '')]),
  )
  return {
    define: {
      __APP_BUILD_SHA__: JSON.stringify(process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 8) ?? 'local'),
      'process.env.NODE_ENV': JSON.stringify(mode === 'production' ? 'production' : 'development'),
      ...viteProcessEnvDefine,
    },
    plugins: [react(), tailwindcss()],
    // Absolute asset URLs so `/` loads JS/CSS on mobile browsers.
    // `base: './'` resolves `./assets/*` from `/home` but breaks on many
    // phones at `https://domain/` (no trailing path segment).
    base: '/',
    build: {
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('node_modules')) {
              if (id.includes('react') || id.includes('react-dom')) return 'vendor-react'
              if (id.includes('@supabase')) return 'vendor-supabase'
              if (id.includes('lucide-react')) return 'vendor-lucide'
              // Everything else (xlsx, pdf, charts…) is left to the bundler so it ships with
              // the lazy page that uses it instead of one 2 MB chunk loaded on every start.
              return undefined
            }
          },
        },
      },
      chunkSizeWarningLimit: 1000,
    },
  }
})

