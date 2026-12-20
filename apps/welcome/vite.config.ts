import { defineConfig } from 'vite'

/**
 * Welcome is served from its own origin. Only the Phi shell may frame it
 * (`frame-ancestors`), and it may talk to nothing but its own files: it reaches
 * Phi only through postMessage, which CSP does not need to allow.
 * Set PHI_SHELL_ORIGIN when building for anywhere but `pnpm dev`.
 */
const shell = process.env.PHI_SHELL_ORIGIN ?? 'http://localhost:5173'

function headers(dev: boolean): Record<string, string> {
  return {
    'Content-Security-Policy': [
      "default-src 'self'",
      "script-src 'self'",
      `style-src 'self'${dev ? " 'unsafe-inline'" : ''}`,
      `connect-src 'self'${dev ? ' ws: wss:' : ''}`,
      "img-src 'self' data:",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
      `frame-ancestors ${shell}`,
    ].join('; '),
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  }
}

export default defineConfig({
  server: { port: 5174, strictPort: true, headers: headers(true) },
  preview: { port: 4174, strictPort: true, headers: headers(false) },
})
