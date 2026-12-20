/**
 * Day 8 acceptance in real browsers (Chromium, Firefox, WebKit), on the
 * production build served with its real headers:
 *
 *   - the launcher opens an app; the first time, the person approves what
 *     it asks for in plain words, and "Not now" opens nothing
 *   - windows tile without overlapping; a narrow screen shows one at a time
 *   - the dock and the keyboard shortcuts work
 *   - the strict Content Security Policy is sent and nothing breaks it
 *   - the storage warning shows when the browser has not promised to keep data
 *   - "Export my data" downloads the whole graph
 *
 * The shell and the Welcome app are built and served on two origins, so the
 * app runs exactly as it would for a person: in a sandboxed frame, through
 * the bridge, with only what it was granted.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type BrowserType, chromium, type Frame, firefox, type Page, webkit } from 'playwright'
import { build, type PreviewServer, preview } from 'vite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const engines = { chromium, firefox, webkit } as const
const selected = (process.env.PHI_BROWSERS ?? 'chromium,firefox,webkit')
  .split(',')
  .map((name) => name.trim())
  .filter((name): name is keyof typeof engines => name in engines)
const chromiumPath = process.env.PHI_CHROMIUM_PATH

const repo = join(import.meta.dirname, '..', '..', '..')
const host = '127.0.0.1'
const shellOrigin = `http://${host}:4173`
const welcomeOrigin = `http://${host}:4174`
const out = mkdtempSync(join(tmpdir(), 'phi-shell-build-'))
const servers: PreviewServer[] = []

/** Builds one package with its own vite.config.ts, then serves the build with its real headers. */
async function buildAndServe(root: string, outDir: string): Promise<void> {
  const configFile = join(root, 'vite.config.ts')
  await build({ root, configFile, logLevel: 'error', build: { outDir, emptyOutDir: true } })
  servers.push(
    await preview({ root, configFile, logLevel: 'error', build: { outDir }, preview: { host } }),
  )
}

beforeAll(async () => {
  // The two configs read these when they load.
  process.env.PHI_APPS = JSON.stringify({ 'app:welcome': welcomeOrigin })
  process.env.PHI_SHELL_ORIGIN = shellOrigin
  await buildAndServe(join(repo, 'apps', 'welcome'), join(out, 'welcome'))
  await buildAndServe(join(repo, 'packages', 'shell'), join(out, 'shell'))
}, 120_000)

afterAll(async () => {
  for (const server of servers) await server.close()
  rmSync(out, { recursive: true, force: true })
})

/** A fresh profile on disk, as a first-time visitor has. */
async function launch(type: BrowserType, name: string, viewport = { width: 1280, height: 800 }) {
  const profile = mkdtempSync(join(tmpdir(), `phi-shell-${name}-`))
  const options = type === chromium && chromiumPath ? { executablePath: chromiumPath } : {}
  const context = await type.launchPersistentContext(profile, {
    headless: true,
    viewport,
    acceptDownloads: true,
    ...options,
  })
  // Every page and frame records CSP violations, so a test can prove there were none.
  await context.addInitScript(() => {
    const seen: string[] = []
    ;(window as unknown as { cspViolations: string[] }).cspViolations = seen
    document.addEventListener('securitypolicyviolation', (event) => {
      seen.push(`${event.violatedDirective} ${event.blockedURI}`)
    })
  })
  const page = context.pages()[0] ?? (await context.newPage())
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  return {
    page,
    errors,
    close: async () => {
      await context.close()
      rmSync(profile, { recursive: true, force: true })
    },
  }
}

async function openShell(page: Page) {
  const response = await page.goto(`${shellOrigin}/`)
  await expect
    .poll(() => page.locator('.phi-status').textContent(), { timeout: 30_000 })
    .toBe('Ready')
  return response
}

const welcomeFrames = (page: Page): Frame[] =>
  page.frames().filter((frame) => frame.url().startsWith(welcomeOrigin))

async function welcomeReady(frame: Frame) {
  await frame.waitForFunction(() => document.body.dataset.ready === 'true', undefined, {
    timeout: 20_000,
  })
}

const cspViolations = (target: Page | Frame) =>
  target.evaluate(() => (window as unknown as { cspViolations: string[] }).cspViolations)

/** Where each shown window is drawn, read from the page. */
const windowBoxes = (page: Page) =>
  page.locator('.phi-window:not([hidden])').evaluateAll((elements) =>
    elements.map((element) => {
      const r = element.getBoundingClientRect()
      return { x: r.x, y: r.y, width: r.width, height: r.height }
    }),
  )

describe.each(selected)('%s', (name) => {
  it('opens Welcome from the launcher after the person approves it, tiles windows, and keeps to the CSP', async () => {
    const browser = await launch(engines[name], name)
    const { page } = browser
    try {
      const response = await openShell(page)

      // The production headers (vite.config.ts).
      const headers = (await response?.allHeaders()) ?? {}
      const csp = headers['content-security-policy'] ?? ''
      expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval'")
      expect(csp).toContain(`frame-src ${welcomeOrigin}`)
      expect(csp).toContain("frame-ancestors 'none'")
      expect(csp).not.toContain('unsafe-inline')
      expect(headers['x-content-type-options']).toBe('nosniff')

      // First visit: the launcher is open.
      const launcher = page.locator('dialog.phi-launcher')
      await expect.poll(() => launcher.evaluate((d) => (d as HTMLDialogElement).open)).toBe(true)
      await page.locator('.phi-launcher-app[data-app="app:welcome"]').click()

      // The approval dialog, in plain words. "Not now" opens nothing.
      const approval = page.locator('dialog.phi-approval')
      await expect
        .poll(() => approval.locator('li').allTextContents())
        .toEqual(['See your notes, people and tasks'])
      await approval.getByRole('button', { name: 'Not now' }).click()
      expect(await page.locator('.phi-window').count()).toBe(0)

      // Again, and this time allow it.
      await page.keyboard.press('Alt+KeyL')
      await page.locator('.phi-launcher-search').fill('welc')
      await page.keyboard.press('Enter')
      await approval.getByRole('button', { name: 'Allow' }).click()
      await expect.poll(() => welcomeFrames(page).length, { timeout: 20_000 }).toBe(1)
      const [first] = welcomeFrames(page) as [Frame]
      await welcomeReady(first)
      expect(await first.locator('#grants').textContent()).toBe(
        'It can read your notes, people and tasks. It cannot change anything.',
      )
      expect(await first.locator('#counts li[data-type="task"]').textContent()).toBe('0 tasks')

      // A change made anywhere shows in the app at once, through the bridge.
      await page.evaluate(() =>
        (
          window as unknown as {
            phi: { person: { createItem(input: object): Promise<unknown> } }
          }
        ).phi.person.createItem({ type: 'task', title: 'Send pricing', props: {} }),
      )
      await expect
        .poll(() => first.locator('#counts li[data-type="task"]').textContent())
        .toBe('1 task')

      // A second window: no second question, and the two tile side by side.
      await page.getByRole('button', { name: 'Apps (Alt+L)' }).click()
      await page.locator('.phi-launcher-app[data-app="app:welcome"]').click()
      await expect.poll(() => welcomeFrames(page).length, { timeout: 20_000 }).toBe(2)
      expect(await approval.evaluate((d) => (d as HTMLDialogElement).open)).toBe(false)
      await welcomeReady(welcomeFrames(page)[1] as Frame)
      // Side by side, same height, not overlapping (after the 120 ms glide).
      await expect
        .poll(async () => {
          const [a, b] = await windowBoxes(page)
          return a && b && a.y === b.y && a.height === b.height && a.x + a.width <= b.x
        })
        .toBe(true)

      // Nothing the shell or the app did broke the CSP.
      expect(await cspViolations(page)).toEqual([])
      for (const frame of welcomeFrames(page)) expect(await cspViolations(frame)).toEqual([])
      expect(browser.errors).toEqual([])
      // Every message the bridge saw came from a mounted frame.
      expect(
        await page.evaluate(
          () => (window as unknown as { phi: { rejected: string[] } }).phi.rejected,
        ),
      ).toEqual([])
    } finally {
      await browser.close()
    }
  }, 180_000)

  it('works from the dock and the keyboard, and shows one window at a time on a narrow screen', async () => {
    const browser = await launch(engines[name], name)
    const { page } = browser
    try {
      await openShell(page)
      await page.locator('.phi-launcher-app[data-app="app:welcome"]').click()
      await page.locator('dialog.phi-approval').getByRole('button', { name: 'Allow' }).click()
      await page.getByRole('button', { name: 'Apps (Alt+L)' }).click()
      await page.locator('.phi-launcher-app[data-app="app:welcome"]').click()
      await expect.poll(() => page.locator('.phi-window').count()).toBe(2)
      const dock = page.locator('.phi-dock-item')
      const pressed = () =>
        dock.evaluateAll((items) => items.map((i) => i.getAttribute('aria-pressed')))

      // The keyboard works while the focus is on the shell.
      await page.locator('.phi-top').click()
      expect(await pressed()).toEqual(['false', 'true'])
      await page.keyboard.press('Alt+KeyM')
      await expect.poll(() => windowBoxes(page).then((boxes) => boxes.length)).toBe(1)
      expect(await dock.nth(1).getAttribute('aria-label')).toBe('Welcome (minimized), Alt+2')
      await page.keyboard.press('Alt+Digit2')
      await expect.poll(() => windowBoxes(page).then((boxes) => boxes.length)).toBe(2)
      await page.keyboard.press('Alt+Enter')
      await expect.poll(() => windowBoxes(page).then((boxes) => boxes.length)).toBe(1)
      await page.keyboard.press('Alt+Enter')
      await page.keyboard.press('Alt+ArrowRight')
      expect(await pressed()).toEqual(['true', 'false'])
      await page.keyboard.press('Alt+KeyW')
      await expect.poll(() => page.locator('.phi-window').count()).toBe(1)

      // The dock: a click on the focused window's button minimizes it; another brings it back.
      await dock.first().click()
      await expect.poll(() => windowBoxes(page).then((boxes) => boxes.length)).toBe(0)
      await dock.first().click()
      await expect.poll(() => windowBoxes(page).then((boxes) => boxes.length)).toBe(1)

      // A phone-sized screen: one window, full width.
      await page.getByRole('button', { name: 'Apps (Alt+L)' }).click()
      await page.locator('.phi-launcher-app[data-app="app:welcome"]').click()
      await expect.poll(() => windowBoxes(page).then((boxes) => boxes.length)).toBe(2)
      await page.setViewportSize({ width: 390, height: 800 })
      await expect.poll(() => page.locator('.phi-area').getAttribute('data-mode')).toBe('single')
      const area = await page.locator('.phi-area').evaluate((e) => e.clientWidth)
      // Windows glide to their new place (a 120 ms transition), so wait for it to finish.
      await expect
        .poll(() => windowBoxes(page).then((boxes) => boxes.map((box) => Math.round(box.width))))
        .toEqual([area])
    } finally {
      await browser.close()
    }
  }, 180_000)

  it('warns when storage is not persistent, and exports everything as one file', async () => {
    const browser = await launch(engines[name], name)
    const { page } = browser
    try {
      await openShell(page)
      await page.evaluate(() =>
        (
          window as unknown as {
            phi: { person: { createItem(input: object): Promise<unknown> } }
          }
        ).phi.person.createItem({ type: 'note', title: 'Acme call', props: { text: 'Hello' } }),
      )
      const persisted = await page.evaluate(() => navigator.storage.persisted())
      const banner = page.locator('.phi-banner')
      await expect.poll(() => banner.isVisible()).toBe(!persisted)
      console.info(`[shell ${name}] storage persisted on first visit: ${persisted}`)

      await page.keyboard.press('Escape') // close the first-visit launcher
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.getByRole('button', { name: 'Export my data' }).click(),
      ])
      expect(download.suggestedFilename()).toMatch(/^phi-export-\d{4}-\d{2}-\d{2}\.json$/)
      const data = JSON.parse(readFileSync((await download.path()) as string, 'utf8'))
      expect(data.format).toBe('phi-export')
      expect(data.items.map((item: { title: string }) => item.title)).toContain('Acme call')
    } finally {
      await browser.close()
    }
  }, 180_000)
})
