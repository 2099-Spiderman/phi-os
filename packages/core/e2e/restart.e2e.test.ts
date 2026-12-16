/**
 * Day 4 acceptance: "Data survives a full browser restart; persistence status is reported."
 *
 * For each browser engine: start the browser with a fresh profile on disk, write
 * to the graph from a Worker (sqlite-wasm on OPFS), quit the whole browser,
 * start it again on the same profile, and read the data back.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type BrowserType, chromium, firefox, webkit } from 'playwright'
import { createServer, type ViteDevServer } from 'vite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const engines = { chromium, firefox, webkit } as const
const selected = (process.env.PHI_BROWSERS ?? 'chromium,firefox,webkit')
  .split(',')
  .map((name) => name.trim())
  .filter((name): name is keyof typeof engines => name in engines)
const chromiumPath = process.env.PHI_CHROMIUM_PATH

let server: ViteDevServer
let baseUrl: string

beforeAll(async () => {
  server = await createServer({
    root: join(import.meta.dirname, 'app'),
    configFile: false,
    logLevel: 'error',
    server: {
      port: 0,
      host: '127.0.0.1',
      fs: { allow: [join(import.meta.dirname, '..', '..', '..')] },
    },
    // sqlite-wasm loads its .wasm next to itself, so Vite must not pre-bundle it.
    optimizeDeps: { exclude: ['@sqlite.org/sqlite-wasm'] },
  })
  await server.listen()
  baseUrl = server.resolvedUrls?.local[0] ?? ''
}, 60_000)

afterAll(async () => {
  await server?.close()
})

async function visit(type: BrowserType, profile: string, action: 'write' | 'read') {
  const options = type === chromium && chromiumPath ? { executablePath: chromiumPath } : {}
  const context = await type.launchPersistentContext(profile, { headless: true, ...options })
  try {
    const page = context.pages()[0] ?? (await context.newPage())
    await page.goto(`${baseUrl}?action=${action}`)
    const handle = await page.waitForFunction(
      () => (window as { __phiResult?: unknown }).__phiResult,
      null,
      {
        timeout: 60_000,
      },
    )
    return (await handle.jsonValue()) as Record<string, unknown>
  } finally {
    await context.close() // quits the browser process for a persistent context
  }
}

describe.each(selected)('%s', (name) => {
  it('keeps the graph after the browser quits and starts again', async () => {
    const profile = mkdtempSync(join(tmpdir(), `phi-${name}-`))
    try {
      const first = await visit(engines[name], profile, 'write')
      expect(first.error).toBeUndefined()
      expect(first.items).toEqual(['Notes from before the restart', 'Rahul'])

      const second = await visit(engines[name], profile, 'read')
      expect(second.error).toBeUndefined()
      expect(second.items).toEqual(['Notes from before the restart', 'Rahul'])
      expect(second.links).toEqual(['mentions'])
      expect(second.operations).toBe(3)
      expect(second.deviceId).toBe(first.deviceId)
      const status = second.status as Record<string, unknown>
      expect(status.location).toBe('opfs')
      expect(status.engine).toBe('sqlite-wasm')
      expect(['boolean', 'string']).toContain(typeof status.persisted)
      console.info(`[restart ${name}] persistence status: ${JSON.stringify(status)}`)
    } finally {
      rmSync(profile, { recursive: true, force: true })
    }
  }, 180_000)
})
