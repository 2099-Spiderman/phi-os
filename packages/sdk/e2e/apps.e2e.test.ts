/**
 * Day 6 acceptance in real browsers (Chromium, Firefox, WebKit), with the app
 * in a sandboxed iframe on a second origin, as the Day 2 design has it:
 *
 *   - "An app without a read grant for a type gets an error on read and
 *     receives no events for that type"
 *   - "A message from an unregistered frame is rejected"
 *   - "Revoking a grant takes effect on the next call"
 *   - "Device identity created on first run" (and kept across a reload)
 *
 * Two Vite servers on different ports are two origins: the shell is one, the
 * app is the other, so the app cannot reach the Core's channel directly.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type BrowserType, chromium, type Frame, firefox, type Page, webkit } from 'playwright'
import { createServer, type ViteDevServer } from 'vite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const engines = { chromium, firefox, webkit } as const
const selected = (process.env.PHI_BROWSERS ?? 'chromium,firefox,webkit')
  .split(',')
  .map((name) => name.trim())
  .filter((name): name is keyof typeof engines => name in engines)
const chromiumPath = process.env.PHI_CHROMIUM_PATH

const servers: ViteDevServer[] = []
let shellUrl: string
let appsUrl: string

async function serve(): Promise<string> {
  const server = await createServer({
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
  servers.push(server)
  return (server.resolvedUrls?.local[0] ?? '').replace(/\/$/, '')
}

beforeAll(async () => {
  shellUrl = await serve()
  appsUrl = await serve()
}, 60_000)

afterAll(async () => {
  for (const server of servers) await server.close()
})

type Answer = { ok: true; value: unknown } | { ok: false; code: string }
interface AppHandle {
  ready: Promise<void>
  call(group: string, name: string, ...args: unknown[]): Promise<Answer>
  events: { id: string; itemType: string }[]
}
interface ShellHandle {
  call(method: string, ...args: unknown[]): Promise<Answer>
  rejected: string[]
  ready: Promise<void>
}

async function openShell(page: Page) {
  page.on('pageerror', (error) => console.error(`[shell] ${error.message}`))
  await page.goto(`${shellUrl}/shell.html?apps=${encodeURIComponent(appsUrl)}`)
  await page.waitForFunction(() => 'shell' in window)
  await page.evaluate(() => (window as unknown as { shell: ShellHandle }).shell.ready)
  const frameNamed = async (name: string): Promise<Frame> => {
    await expect
      .poll(() => page.frame({ name })?.url() ?? '', { timeout: 20_000 })
      .toContain('/app.html')
    const frame = page.frame({ name }) as Frame
    await frame.waitForFunction(() => 'app' in window)
    return frame
  }
  return {
    tasks: await frameNamed('tasks'),
    writer: await frameNamed('writer'),
    stranger: await frameNamed('stranger'),
  }
}

/** One SDK call inside an app frame, such as `app(frame, 'items', 'create', {...})`. */
function app(frame: Frame, group: string, name: string, ...args: unknown[]): Promise<Answer> {
  return frame.evaluate(
    ([g, n, a]) => (window as unknown as { app: AppHandle }).app.call(g, n, ...a),
    [group, name, args] as const,
  )
}

/** One Core call as the person, from the shell page. */
function person(page: Page, method: string, ...args: unknown[]): Promise<Answer> {
  return page.evaluate(
    ([m, a]) => (window as unknown as { shell: ShellHandle }).shell.call(m, ...a),
    [method, args] as const,
  )
}

function value<T>(answer: Answer): T {
  if (!answer.ok) throw new Error(`Refused: ${answer.code}`)
  return answer.value as T
}

const denied = { ok: false, code: 'permission_denied' }

describe.each(selected)('%s', (name) => {
  it('enforces grants on an app in a sandboxed frame on another origin, and rejects unmounted frames', async () => {
    const profile = mkdtempSync(join(tmpdir(), `phi-apps-${name}-`))
    const type: BrowserType = engines[name]
    const options = type === chromium && chromiumPath ? { executablePath: chromiumPath } : {}
    const context = await type.launchPersistentContext(profile, { headless: true, ...options })
    try {
      const page = context.pages()[0] ?? (await context.newPage())
      const { tasks, stranger } = await openShell(page)
      expect(new URL(tasks.url()).origin).toBe(appsUrl)
      expect(appsUrl).not.toBe(shellUrl)

      // The app works within its grants, and its writes carry its own name.
      await tasks.evaluate(() => (window as unknown as { app: AppHandle }).app.ready)
      const made = await app(tasks, 'items', 'create', { type: 'task', title: 'From the app' })
      expect(made).toMatchObject({ ok: true, value: { origin: 'app:tasks' } })
      expect(await app(tasks, 'items', 'create', { type: 'note', title: 'No' })).toEqual(denied)

      // The person's note: the app gets an error on read and never an event for it.
      const note = value<{ id: string }>(
        await person(page, 'createItem', { type: 'note', title: 'Private note' }),
      )
      const task = value<{ id: string }>(
        await person(page, 'createItem', { type: 'task', title: 'Shared task' }),
      )
      await expect
        .poll(() =>
          tasks.evaluate(() =>
            (window as unknown as { app: AppHandle }).app.events.map((e) => e.itemType),
          ),
        )
        .toEqual(['task', 'task'])
      expect(await app(tasks, 'items', 'list', { type: 'note' })).toEqual(denied)
      expect(await app(tasks, 'items', 'get', note.id)).toEqual(denied)
      expect(await app(tasks, 'search', 'query', 'private')).toEqual({ ok: true, value: [] })

      // A frame that was never mounted is rejected, and nothing it asked for happened.
      expect(await app(stranger, 'items', 'create', { type: 'task', title: 'Sneaky' })).toEqual({
        ok: false,
        code: 'unregistered_frame',
      })
      expect(
        await page.evaluate(() => (window as unknown as { shell: ShellHandle }).shell.rejected),
      ).toContain('unregistered_frame')

      // Revoking takes effect on the app's very next call.
      value(await person(page, 'revokeGrant', 'app:tasks', { access: 'read', target: 'task' }))
      expect(await app(tasks, 'items', 'get', task.id)).toEqual(denied)
      const tasksNow = value<{ title: string }[]>(await person(page, 'listItems', { type: 'task' }))
      expect(tasksNow.map((t) => t.title).sort()).toEqual(['From the app', 'Shared task'])

      // The permissions panel data shows the revoke.
      const panel = value<{ id: string; missing: { read: string[] } }[]>(
        await person(page, 'permissions'),
      )
      expect(panel.find((p) => p.id === 'app:tasks')?.missing.read).toEqual(['task'])

      // The device identity was made on first run, and a reload finds the same one.
      const identity = value<{ algorithm: string; publicKey: string }>(
        await person(page, 'identity'),
      )
      expect(identity.algorithm).toBe('Ed25519')
      await page.reload()
      await page.waitForFunction(() => 'shell' in window)
      expect(value(await person(page, 'identity'))).toEqual(identity)
    } finally {
      await context.close()
      rmSync(profile, { recursive: true, force: true })
    }
  }, 180_000)
  it('delivers a write from one app frame to another, through the bridge: p95 under 100 ms over 1,000 writes', async () => {
    const profile = mkdtempSync(join(tmpdir(), `phi-apps-bench-${name}-`))
    const type: BrowserType = engines[name]
    const options = type === chromium && chromiumPath ? { executablePath: chromiumPath } : {}
    const context = await type.launchPersistentContext(profile, { headless: true, ...options })
    try {
      const page = context.pages()[0] ?? (await context.newPage())
      const { tasks, writer } = await openShell(page)
      for (const frame of [tasks, writer]) {
        await frame.evaluate(() => (window as unknown as { app: AppHandle }).app.ready)
      }
      // One write every 25 ms, longer than the 16 ms coalescing window, as in Day 5.
      const sent = await writer.evaluate(() =>
        (
          window as unknown as {
            app: { burst(n: number, gap: number): Promise<Record<string, number>> }
          }
        ).app.burst(1000, 25),
      )
      await expect
        .poll(
          () =>
            tasks.evaluate(
              () =>
                Object.keys((window as unknown as { app: { received: object } }).app.received)
                  .length,
            ),
          { timeout: 20_000 },
        )
        .toBe(1000)
      const received = await tasks.evaluate(
        () => (window as unknown as { app: { received: Record<string, number> } }).app.received,
      )
      const latencies = Object.entries(sent)
        .map(([id, at]) => (received[id] ?? Number.POSITIVE_INFINITY) - at)
        .sort((a, b) => a - b)
      expect(latencies).toHaveLength(1000)
      const p50 = latencies[499] ?? 0
      const p95 = latencies[949] ?? 0
      console.info(
        `[bench bridge ${name}] app frame to app frame through the bridge, 1,000 writes: p50 ${p50.toFixed(1)} ms, p95 ${p95.toFixed(1)} ms`,
      )
      expect(p95).toBeLessThan(100)
    } finally {
      await context.close()
      rmSync(profile, { recursive: true, force: true })
    }
  }, 240_000)
})
