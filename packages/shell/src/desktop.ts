/**
 * The Phi desktop (Day 8): the dock, the launcher, app windows, the approval
 * dialog, and the storage warning. Plain DOM, no framework: the shell is
 * small, and every element here is one the page builds itself, so the strict
 * Content Security Policy needs no exceptions.
 *
 * Every action works from the keyboard (Day 2: "every action is reachable
 * from the keyboard"):
 *   Alt+L  open the launcher          Alt+W  close the focused window
 *   Alt+M  minimize it                Alt+Enter  maximize or restore it
 *   Alt+→ / Alt+←  next or previous window   Alt+1 … Alt+9  the nth window in the dock
 * Keys typed inside an app go to the app, so these work while the focus is
 * on the shell (Tab or a click on the dock moves it there).
 */
import type { CoreClient, PrincipalView } from '@phi/core/client'
import type { CatalogApp } from './catalog.ts'
import { type AppWindow, type Layout, WindowManager } from './windows.ts'
import { describeGrants } from './words.ts'

export interface DesktopOptions {
  root: HTMLElement
  person: CoreClient
  apps: CatalogApp[]
  /** Registers a frame with the app bridge; returns the function that unregisters it. */
  mount(appId: string, frame: Window, origin: string): () => void
}

type Child = Node | string | false | null | undefined

/** Makes an element. `on*` keys are event listeners; everything else is an attribute. */
function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, string | boolean | ((event: Event) => void)> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (typeof value === 'function') element.addEventListener(key.slice(2), value)
    else if (value === true) element.setAttribute(key, '')
    else if (value !== false) element.setAttribute(key, value)
  }
  for (const child of children) if (child) element.append(child)
  return element
}

interface Shown {
  element: HTMLElement
  frame: HTMLIFrameElement
  unmount: () => void
}

export class Desktop {
  readonly windows = new WindowManager()
  private readonly shown = new Map<string, Shown>()
  private readonly area: HTMLElement
  private readonly dockList: HTMLElement
  private readonly launcher: HTMLDialogElement
  private readonly launcherList: HTMLElement
  private readonly search: HTMLInputElement
  private readonly approval: HTMLDialogElement
  private readonly banner: HTMLElement
  private readonly status: HTMLElement
  private lastLayout: Layout | undefined

  constructor(private readonly options: DesktopOptions) {
    const { root } = options
    this.status = h('span', { class: 'phi-status', role: 'status' }, 'Starting Phi…')
    this.banner = h('div', {
      class: 'phi-banner',
      hidden: true,
      role: 'region',
      'aria-label': 'Storage',
    })
    this.area = h('main', { class: 'phi-area', 'aria-label': 'Desktop' })
    this.dockList = h('div', { class: 'phi-dock-windows' })
    this.search = h('input', {
      type: 'search',
      class: 'phi-launcher-search',
      placeholder: 'Find an app',
      'aria-label': 'Find an app',
      oninput: () => this.renderLauncher(),
      onkeydown: (event) => this.launcherKeys(event as KeyboardEvent),
    })
    this.launcherList = h('ul', { class: 'phi-launcher-list', role: 'list' })
    this.launcher = h(
      'dialog',
      { class: 'phi-launcher', 'aria-label': 'Apps' },
      h('h2', {}, 'Apps'),
      this.search,
      this.launcherList,
      h(
        'button',
        { type: 'button', class: 'phi-quiet', onclick: () => this.launcher.close() },
        'Close',
      ),
    )
    this.approval = h('dialog', { class: 'phi-approval', 'aria-label': 'Allow this app?' })

    root.replaceChildren(
      h(
        'header',
        { class: 'phi-top' },
        h('span', { class: 'phi-brand' }, 'Phi'),
        this.status,
        h(
          'button',
          { type: 'button', class: 'phi-quiet', onclick: () => void this.exportData() },
          'Export my data',
        ),
      ),
      this.banner,
      this.area,
      h(
        'nav',
        { class: 'phi-dock', 'aria-label': 'Dock' },
        h(
          'button',
          {
            type: 'button',
            class: 'phi-dock-apps',
            'aria-label': 'Apps (Alt+L)',
            title: 'Apps (Alt+L)',
            onclick: () => this.openLauncher(),
          },
          '⊞',
        ),
        this.dockList,
      ),
      this.launcher,
      this.approval,
    )

    this.windows.onChange(() => this.render())
    new ResizeObserver(() => this.render()).observe(this.area)
    document.addEventListener('keydown', (event) => this.shortcuts(event))
    // A click inside an app frame never reaches the shell, but the shell loses
    // focus to that frame; that is how the shell knows which window was clicked.
    window.addEventListener('blur', () => {
      setTimeout(() => {
        for (const [id, shown] of this.shown) {
          if (document.activeElement === shown.frame && this.windows.focused?.id !== id) {
            this.windows.focus(id)
          }
        }
      }, 0)
    })
  }

  setStatus(text: string): void {
    this.status.textContent = text
  }

  // ---------------------------------------------------------------- launcher

  openLauncher(): void {
    this.search.value = ''
    this.renderLauncher()
    if (!this.launcher.open) this.launcher.showModal()
    this.search.focus()
  }

  private matchingApps(): CatalogApp[] {
    const query = this.search.value.trim().toLowerCase()
    return this.options.apps.filter(
      (app) =>
        !query ||
        app.manifest.name.toLowerCase().includes(query) ||
        app.summary.toLowerCase().includes(query),
    )
  }

  private renderLauncher(): void {
    const apps = this.matchingApps()
    this.launcherList.replaceChildren(
      ...(apps.length === 0
        ? [h('li', { class: 'phi-empty' }, 'No app matches.')]
        : apps.map((app) =>
            h(
              'li',
              {},
              h(
                'button',
                {
                  type: 'button',
                  class: 'phi-launcher-app',
                  'data-app': app.manifest.id,
                  onclick: () => {
                    this.launcher.close()
                    void this.launch(app)
                  },
                },
                h('span', { class: 'phi-glyph', 'aria-hidden': 'true' }, app.glyph),
                h('span', { class: 'phi-app-name' }, app.manifest.name),
                h('span', { class: 'phi-app-summary' }, app.summary),
              ),
            ),
          )),
    )
  }

  private launcherKeys(event: KeyboardEvent): void {
    const buttons = [...this.launcherList.querySelectorAll<HTMLButtonElement>('button')]
    if (event.key === 'Enter' && buttons[0]) {
      event.preventDefault()
      buttons[0].click()
    } else if (event.key === 'ArrowDown' && buttons[0]) {
      event.preventDefault()
      buttons[0].focus()
    }
  }

  // ---------------------------------------------------------------- opening apps

  /**
   * Opens an app in a new window. The first time (or when its manifest asks
   * for more), the person sees in plain words what it wants and decides.
   */
  async launch(app: CatalogApp): Promise<AppWindow | undefined> {
    const view = await this.options.person.installApp(app.manifest)
    if (view.awaitingApproval) {
      const allowed = await this.ask(app, view)
      if (!allowed) return undefined
      await this.options.person.approveApp(app.manifest.id)
    }
    return this.windows.open(app.manifest.id, app.manifest.name)
  }

  private ask(app: CatalogApp, view: PrincipalView): Promise<boolean> {
    return new Promise((resolve) => {
      const done = (allowed: boolean) => {
        this.approval.close()
        resolve(allowed)
      }
      this.approval.replaceChildren(
        h('h2', {}, `Allow ${app.manifest.name}?`),
        h('p', {}, `${app.manifest.name} wants to:`),
        h(
          'ul',
          { class: 'phi-asks' },
          ...describeGrants(view.missing).map((line) => h('li', {}, line)),
        ),
        h('p', { class: 'phi-fine' }, 'You can take any of this back later.'),
        h(
          'div',
          { class: 'phi-actions' },
          h(
            'button',
            { type: 'button', class: 'phi-quiet', onclick: () => done(false) },
            'Not now',
          ),
          h('button', { type: 'button', class: 'phi-primary', onclick: () => done(true) }, 'Allow'),
        ),
      )
      // Escape closes the dialog: the same as "Not now".
      this.approval.oncancel = () => resolve(false)
      this.approval.showModal()
      this.approval.querySelector<HTMLButtonElement>('.phi-primary')?.focus()
    })
  }

  // ---------------------------------------------------------------- windows

  private makeWindow(window: AppWindow): Shown {
    const app = this.options.apps.find((a) => a.manifest.id === window.appId) as CatalogApp
    const url = new URL(app.path, app.origin)
    url.searchParams.set('phiShell', location.origin)
    const frame = h('iframe', {
      title: window.title,
      // Scripts run and the app keeps its own origin; nothing else (no top
      // navigation, popups, forms or downloads). Its origin differs from the
      // shell's, so it cannot reach the shell (web.dev, sandboxed iframes).
      sandbox: 'allow-scripts allow-same-origin',
      referrerpolicy: 'no-referrer',
      src: url.href,
    })
    const element = h(
      'section',
      {
        class: 'phi-window',
        'data-window': window.id,
        'aria-label': `${window.title} window`,
        onpointerdown: () => this.windows.focus(window.id),
      },
      h(
        'div',
        { class: 'phi-titlebar', ondblclick: () => this.windows.toggleMaximize(window.id) },
        h('span', { class: 'phi-title' }, window.title),
        h(
          'button',
          {
            type: 'button',
            class: 'phi-control',
            'aria-label': `Minimize ${window.title}`,
            title: 'Minimize (Alt+M)',
            onclick: () => this.windows.minimize(window.id),
          },
          '–',
        ),
        h(
          'button',
          {
            type: 'button',
            class: 'phi-control phi-maximize',
            'aria-label': `Maximize ${window.title}`,
            title: 'Maximize (Alt+Enter)',
            onclick: () => this.windows.toggleMaximize(window.id),
          },
          '□',
        ),
        h(
          'button',
          {
            type: 'button',
            class: 'phi-control',
            'aria-label': `Close ${window.title}`,
            title: 'Close (Alt+W)',
            onclick: () => this.windows.close(window.id),
          },
          '×',
        ),
      ),
      frame,
    )
    this.area.append(element)
    // The frame's window object exists as soon as it is in the page and stays
    // the same through its navigation, so it is registered before the app loads.
    const unmount = this.options.mount(window.appId, frame.contentWindow as Window, app.origin)
    return { element, frame, unmount }
  }

  private render(): void {
    const open = this.windows.list()
    for (const [id, shown] of this.shown) {
      if (!this.windows.get(id)) {
        shown.unmount()
        shown.element.remove()
        this.shown.delete(id)
      }
    }
    for (const window of open) {
      if (!this.shown.has(window.id)) this.shown.set(window.id, this.makeWindow(window))
    }
    const layout = this.windows.layout({
      width: this.area.clientWidth,
      height: this.area.clientHeight,
    })
    this.lastLayout = layout
    this.area.dataset.mode = layout.mode
    const focused = this.windows.focused
    for (const window of open) {
      const shown = this.shown.get(window.id) as Shown
      const rect = layout.rects.get(window.id)
      shown.element.hidden = rect === undefined
      if (rect) {
        const style = shown.element.style
        style.left = `${rect.x}px`
        style.top = `${rect.y}px`
        style.width = `${rect.width}px`
        style.height = `${rect.height}px`
      }
      shown.element.classList.toggle('phi-focused', focused?.id === window.id)
      const maximize = shown.element.querySelector('.phi-maximize')
      maximize?.setAttribute(
        'aria-label',
        `${window.maximized ? 'Restore' : 'Maximize'} ${window.title}`,
      )
    }
    this.renderDock(open, focused)
  }

  private renderDock(open: readonly AppWindow[], focused: AppWindow | undefined): void {
    this.dockList.replaceChildren(
      ...open.map((window, i) => {
        const app = this.options.apps.find((a) => a.manifest.id === window.appId)
        const state = window.minimized
          ? 'minimized'
          : focused?.id === window.id
            ? 'focused'
            : 'open'
        return h(
          'button',
          {
            type: 'button',
            class: `phi-dock-item phi-${state}`,
            'data-window': window.id,
            'aria-label': `${window.title}${window.minimized ? ' (minimized)' : ''}${i < 9 ? `, Alt+${i + 1}` : ''}`,
            'aria-pressed': focused?.id === window.id ? 'true' : 'false',
            title: window.title,
            onclick: () =>
              focused?.id === window.id
                ? this.windows.minimize(window.id)
                : this.windows.focus(window.id),
          },
          h('span', { class: 'phi-glyph', 'aria-hidden': 'true' }, app?.glyph ?? '•'),
        )
      }),
    )
  }

  /** The layout last drawn, for tests. */
  get layout(): Layout | undefined {
    return this.lastLayout
  }

  private shortcuts(event: KeyboardEvent): void {
    if (!event.altKey || event.ctrlKey || event.metaKey) return
    const focused = this.windows.focused
    const run = (fn: () => void) => {
      event.preventDefault()
      fn()
    }
    // event.code, not event.key: on a Mac, Alt (Option) changes the letter typed.
    const actions: Record<string, (() => void) | undefined> = {
      KeyL: () => this.openLauncher(),
      KeyW: focused && (() => this.windows.close(focused.id)),
      KeyM: focused && (() => this.windows.minimize(focused.id)),
      Enter: focused && (() => this.windows.toggleMaximize(focused.id)),
      ArrowRight: () => this.windows.cycle(1),
      ArrowLeft: () => this.windows.cycle(-1),
    }
    const action = actions[event.code]
    if (action) {
      run(action)
      return
    }
    const digit = /^Digit([1-9])$/.exec(event.code)?.[1]
    if (digit) {
      const window = this.windows.list()[Number(digit) - 1]
      if (window) run(() => this.windows.focus(window.id))
    }
  }

  // ---------------------------------------------------------------- storage

  /**
   * Warns when the browser has not promised to keep Phi's data (Day 2:
   * "the shell detects a failed persistence check and warns the user").
   * Safari may delete a site's script-written data after 7 days without a
   * visit unless storage is persistent (MDN, Storage quotas and eviction).
   */
  async checkStorage(): Promise<void> {
    const storage = navigator.storage
    if (!storage?.persisted) return
    if (await storage.persisted()) return
    const message = h(
      'span',
      {},
      'This browser has not promised to keep Phi’s data, and may clear it when space runs low. ',
    )
    const keep = h(
      'button',
      {
        type: 'button',
        class: 'phi-primary',
        onclick: async () => {
          const granted = storage.persist ? await storage.persist().catch(() => false) : false
          if (granted) {
            this.banner.replaceChildren(h('span', {}, 'Done: this browser will keep Phi’s data.'))
            setTimeout(() => {
              this.banner.hidden = true
            }, 4000)
          } else {
            message.textContent =
              'The browser said no. Export a copy of your data now and then to be safe. '
            keep.remove()
          }
        },
      },
      'Keep my data',
    )
    this.banner.replaceChildren(
      message,
      keep,
      h(
        'button',
        { type: 'button', class: 'phi-quiet', onclick: () => void this.exportData() },
        'Export a copy',
      ),
      h(
        'button',
        {
          type: 'button',
          class: 'phi-quiet',
          'aria-label': 'Dismiss',
          onclick: () => {
            this.banner.hidden = true
          },
        },
        '×',
      ),
    )
    this.banner.hidden = false
  }

  /** Downloads the whole graph as one JSON file (docs/EXPORT.md). */
  async exportData(): Promise<void> {
    const data = await this.options.person.exportGraph()
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const link = h('a', { href: url, download: `phi-export-${data.exportedAt.slice(0, 10)}.json` })
    document.body.append(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 10_000)
  }
}
