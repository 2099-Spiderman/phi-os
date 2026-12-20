import { defineConfig, type Plugin } from 'vite'

/**
 * Where each app is served (Day 8). Every app has its own origin, so apps
 * cannot reach each other. Set PHI_APPS to a JSON object when building, e.g.
 *   PHI_APPS='{"app:welcome":"https://welcome.apps.example"}' pnpm build
 * Without it, `pnpm dev` uses one local port per app.
 */
function appOrigins(): Record<string, string> {
  const fallback = { 'app:welcome': 'http://localhost:5174' }
  if (!process.env.PHI_APPS) return fallback
  const parsed = JSON.parse(process.env.PHI_APPS) as Record<string, string>
  for (const origin of Object.values(parsed)) {
    if (!/^https?:\/\/[^/\s]+$/.test(origin)) throw new Error(`PHI_APPS: not an origin: ${origin}`)
  }
  return parsed
}

/**
 * The shell's Content Security Policy (Day 2 threat table, Day 8): scripts and
 * styles only from Phi's own files, no inline code, frames only from the
 * apps' origins, and no one may frame the shell. 'wasm-unsafe-eval' lets
 * SQLite's WebAssembly compile; it does not allow eval of JavaScript.
 * `dev` relaxes only what Vite's live reload needs (injected styles, its socket).
 */
export function contentSecurityPolicy(frames: readonly string[], dev = false): string {
  return [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    `style-src 'self'${dev ? " 'unsafe-inline'" : ''}`,
    "img-src 'self' data: blob:",
    `connect-src 'self'${dev ? ' ws: wss:' : ''}`,
    "worker-src 'self'",
    `frame-src ${frames.join(' ') || "'none'"}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ')
}

function headers(dev: boolean): Record<string, string> {
  return {
    'Content-Security-Policy': contentSecurityPolicy(Object.values(appOrigins()), dev),
    // Keeps other sites' windows from holding a reference to Phi's.
    'Cross-Origin-Opener-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  }
}

/** Writes the app origins into the page, where catalog.ts reads them. */
function phiApps(): Plugin {
  return {
    name: 'phi-apps',
    transformIndexHtml: () => [
      {
        tag: 'meta',
        attrs: { name: 'phi-apps', content: JSON.stringify(appOrigins()) },
        injectTo: 'head',
      },
    ],
  }
}

// The Core keeps its database with the opfs-sahpool VFS, which needs no
// cross-origin isolation headers (sqlite.org persistence guide), so the shell
// does not send COEP; that lets it frame apps from their own origins.
// Vite must not pre-bundle sqlite-wasm (github.com/sqlite/sqlite-wasm README).
export default defineConfig({
  plugins: [phiApps()],
  server: { port: 5173, strictPort: true, headers: headers(true) },
  preview: { port: 4173, strictPort: true, headers: headers(false) },
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['@sqlite.org/sqlite-wasm'] },
})
