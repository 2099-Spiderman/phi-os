/**
 * Day 5 acceptance in real browsers (Chromium, Firefox, WebKit):
 *
 *   - "A write in one frame reaches a subscriber in another frame in under
 *     100 ms (95th percentile over 1,000 writes)"
 *   - "A second tab sees changes; closing the leader tab hands the Core to
 *     another tab without data loss"
 *
 * Each tab starts a Core Worker; one wins the Web Lock and owns the database
 * on OPFS; every tab and frame talks to it over BroadcastChannel.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  type BrowserContext,
  type BrowserType,
  chromium,
  firefox,
  type Page,
  webkit,
} from 'playwright'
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
    optimizeDeps: { exclude: ['@sqlite.org/sqlite-wasm'] },
  })
  await server.listen()
  baseUrl = (server.resolvedUrls?.local[0] ?? '').replace(/\/$/, '')
}, 60_000)

afterAll(async () => {
  await server?.close()
})

/** A fresh browser profile on disk, so OPFS behaves as it does for a real user. */
async function launch(type: BrowserType, name: string) {
  const profile = mkdtempSync(join(tmpdir(), `phi-tabs-${name}-`))
  const options = type === chromium && chromiumPath ? { executablePath: chromiumPath } : {}
  const context = await type.launchPersistentContext(profile, { headless: true, ...options })
  return {
    context,
    close: async () => {
      await context.close()
      rmSync(profile, { recursive: true, force: true })
    },
  }
}

interface TabState {
  leader: boolean
  error?: string
}

async function openTab(context: BrowserContext, tab: string, reuse?: Page): Promise<Page> {
  const page = reuse ?? (await context.newPage())
  page.on('pageerror', (error) => console.error(`[${tab}] ${error.message}`))
  await page.goto(`${baseUrl}/tab.html?tab=${tab}&db=tabs.db`)
  await page.waitForFunction(() => (window as { phi?: unknown }).phi !== undefined)
  return page
}

const isLeader = (page: Page) =>
  page.evaluate(() => {
    const phi = (window as unknown as { phi: TabState }).phi
    if (phi.error) throw new Error(phi.error)
    return phi.leader
  })

describe.each(selected)('%s', (name) => {
  it('delivers a write in one frame to a subscriber in another frame: p95 under 100 ms over 1,000 writes', async () => {
    const browser = await launch(engines[name], name)
    try {
      const page = browser.context.pages()[0] ?? (await browser.context.newPage())
      page.on('pageerror', (error) => console.error(`[frames] ${error.message}`))
      await page.goto(`${baseUrl}/frames.html`)
      await page.waitForFunction(() => 'measure' in window)
      const latencies = await page.evaluate(() =>
        (window as unknown as { measure: (n: number) => Promise<number[]> }).measure(1000),
      )
      expect(latencies).toHaveLength(1000)
      const sorted = [...latencies].sort((a, b) => a - b)
      const p50 = sorted[499] ?? 0
      const p95 = sorted[949] ?? 0
      console.info(
        `[bench frames ${name}] frame-to-frame write to event, 1,000 writes: p50 ${p50.toFixed(1)} ms, p95 ${p95.toFixed(1)} ms`,
      )
      expect(p95).toBeLessThan(100)
    } finally {
      await browser.close()
    }
  }, 240_000)

  it('shares changes between tabs and hands the Core to the next tab when the leader tab closes', async () => {
    const browser = await launch(engines[name], name)
    try {
      const a = await openTab(browser.context, 'a', browser.context.pages()[0])
      await expect.poll(() => isLeader(a), { timeout: 30_000 }).toBe(true)
      const b = await openTab(browser.context, 'b')
      expect(await isLeader(b)).toBe(false)

      // A second tab sees changes made in the first.
      await a.evaluate(async () => {
        const { client } = (
          window as unknown as { phi: { client: import('../src/index.ts').CoreClient } }
        ).phi
        await client.hello()
        const rahul = await client.createItem({
          type: 'person',
          title: 'Rahul',
          props: { name: 'Rahul' },
        })
        // The TODO rule runs in the leader's Worker too.
        await client.createItem({
          type: 'note',
          title: 'Acme call',
          props: { text: 'TODO: send pricing to Rahul' },
        })
        return rahul.id
      })
      await expect
        .poll(() =>
          b.evaluate(() =>
            (
              window as unknown as { phi: { events: { topic: string; itemType: string }[] } }
            ).phi.events
              .filter((e) => e.topic === 'item.created')
              .map((e) => e.itemType),
          ),
        )
        .toEqual(['person', 'note', 'task'])

      // Tab B starts 20 writes, and the leader tab closes while they are in flight.
      await b.evaluate(() => {
        const phi = (
          window as unknown as {
            phi: { client: import('../src/index.ts').CoreClient; pending?: Promise<unknown> }
          }
        ).phi
        phi.pending = Promise.all(
          Array.from({ length: 20 }, (_, i) =>
            phi.client.createItem({ type: 'task', title: `During ${i}` }),
          ),
        )
      })
      await a.close()

      // Tab B's own Worker becomes leader and every write lands exactly once.
      await expect.poll(() => isLeader(b), { timeout: 30_000 }).toBe(true)
      const result = await b.evaluate(async () => {
        const phi = (
          window as unknown as {
            phi: { client: import('../src/index.ts').CoreClient; pending?: Promise<unknown> }
          }
        ).phi
        await phi.pending
        await phi.client.createItem({ type: 'task', title: 'After the handover' })
        const hello = await phi.client.hello()
        const tasks = await phi.client.listItems({ type: 'task', limit: 1000 })
        const people = await phi.client.listItems({ type: 'person' })
        return {
          leader: hello.leaderId,
          tasks: tasks.map((t) => t.title),
          people: people.map((p) => p.title),
        }
      })
      expect(result.leader).toBe('b')
      expect(result.people).toEqual(['Rahul'])
      expect(result.tasks).toHaveLength(22)
      expect(new Set(result.tasks).size).toBe(22)
      expect(result.tasks).toContain('Send pricing to Rahul')
      expect(result.tasks).toContain('After the handover')
      for (let i = 0; i < 20; i++) expect(result.tasks).toContain(`During ${i}`)

      // A tab opened after the handover joins the new leader and sees everything.
      const c = await openTab(browser.context, 'c')
      expect(await isLeader(c)).toBe(false)
      const seenByC = await c.evaluate(async () => {
        const { client } = (
          window as unknown as { phi: { client: import('../src/index.ts').CoreClient } }
        ).phi
        return (await client.listItems({ type: 'task', limit: 1000 })).length
      })
      expect(seenByC).toBe(22)
    } finally {
      await browser.close()
    }
  }, 240_000)
})
