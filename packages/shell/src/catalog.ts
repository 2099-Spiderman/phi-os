/**
 * The apps the shell knows how to open (Day 8). Week 1 ships one stand-in,
 * Welcome; Notes, Tasks, Calendar and Files join in Week 2.
 *
 * Each app is served from its own origin, so apps can never reach each
 * other's pages or storage: two frames on one origin could (Day 2 design,
 * "How an app is isolated"). Where each app lives is set when the shell is
 * built (`PHI_APPS`, see vite.config.ts) and read from a meta tag, so the same
 * code runs on a laptop, a server or a Phi device.
 */
import type { AppManifestInput } from '@phi/core/client'

export interface CatalogApp {
  manifest: AppManifestInput & { id: string; name: string }
  /** One letter or symbol for the dock and launcher until apps have icons. */
  glyph: string
  /** One line for the launcher. */
  summary: string
  /** The app's own origin, like `https://welcome.apps.phi.example`. */
  origin: string
  /** Path of the app's page on that origin. */
  path: string
}

export const welcomeManifest = {
  id: 'app:welcome',
  name: 'Welcome',
  version: '1.0.0',
  permissions: { read: ['note', 'person', 'task'] },
} satisfies AppManifestInput

/** Default origins for `pnpm dev` (one Vite server per app). */
export const DEV_APP_ORIGINS: Record<string, string> = {
  'app:welcome': 'http://localhost:5174',
}

/** The catalog, given each app's origin. Apps without a configured origin are left out. */
export function catalog(origins: Record<string, string>): CatalogApp[] {
  const apps: Omit<CatalogApp, 'origin'>[] = [
    {
      manifest: welcomeManifest,
      glyph: 'W',
      summary: 'What Phi is, and a live count of what it holds',
      path: '/',
    },
  ]
  return apps.flatMap((app) => {
    const origin = origins[app.manifest.id]
    return origin ? [{ ...app, origin }] : []
  })
}

/** Reads the app origins the build wrote into `<meta name="phi-apps">`. */
export function originsFromPage(doc: Document): Record<string, string> {
  const content = doc.querySelector('meta[name="phi-apps"]')?.getAttribute('content')
  if (!content) return DEV_APP_ORIGINS
  try {
    const parsed = JSON.parse(content) as Record<string, unknown>
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] =>
          typeof entry[1] === 'string' && /^https?:\/\/[^/\s]+$/.test(entry[1]),
      ),
    )
  } catch {
    return {}
  }
}
