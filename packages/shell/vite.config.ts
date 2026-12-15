import { defineConfig } from 'vite'

// SQLite WASM needs cross-origin isolation for OPFS, and Vite must not pre-bundle it.
// Both settings come from the sqlite-wasm README (github.com/sqlite/sqlite-wasm).
const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
}

export default defineConfig({
  server: { headers: isolation },
  preview: { headers: isolation },
  optimizeDeps: { exclude: ['@sqlite.org/sqlite-wasm'] },
})
