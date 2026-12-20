/**
 * The window manager (Day 8): which app windows are open, which one has
 * focus, and where each one goes on the screen.
 *
 * Plain logic with no DOM, so it is tested in Node and every browser. The
 * Day 2 design fixes the layout rules: windows are tiled on a desktop, and a
 * phone shows one full-screen app at a time. Phi assumes no screen size
 * (Day 1 hardware-ready rule), so the layout is worked out from the space it
 * is given, every time.
 */

export interface AppWindow {
  /** Unique per window. One app may have several windows. */
  id: string
  appId: string
  title: string
  minimized: boolean
  maximized: boolean
}

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface Layout {
  /** `tiled` shares the screen; `single` shows one window filling it. */
  mode: 'tiled' | 'single'
  /** Where each shown window goes. Minimized windows (and, in single mode, all but one) are absent. */
  rects: Map<string, Rect>
}

/** Narrower than this, Phi shows one window at a time, as on a phone. */
export const SINGLE_WINDOW_BELOW = 720
/** Space between tiled windows, in CSS pixels. */
export const GAP = 8

export class WindowManager {
  private windows: AppWindow[] = []
  /** Focus history, most recent last, so closing a window focuses the one used before it. */
  private focusOrder: string[] = []
  private readonly listeners = new Set<() => void>()
  private counter = 0

  /** Every window, in the order it was opened (the dock's order). */
  list(): readonly AppWindow[] {
    return this.windows
  }

  get(id: string): AppWindow | undefined {
    return this.windows.find((w) => w.id === id)
  }

  /** The window with focus, if any is open and not minimized. */
  get focused(): AppWindow | undefined {
    for (let i = this.focusOrder.length - 1; i >= 0; i--) {
      const window = this.get(this.focusOrder[i] as string)
      if (window && !window.minimized) return window
    }
    return undefined
  }

  /** Called after every change. Returns a function that stops listening. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  open(appId: string, title: string): AppWindow {
    const window: AppWindow = {
      id: `w${++this.counter}`,
      appId,
      title,
      minimized: false,
      maximized: false,
    }
    this.windows.push(window)
    this.touch(window.id)
    this.changed()
    return window
  }

  close(id: string): void {
    if (!this.get(id)) return
    this.windows = this.windows.filter((w) => w.id !== id)
    this.focusOrder = this.focusOrder.filter((f) => f !== id)
    this.changed()
  }

  /** Focuses a window, bringing it back if it was minimized. */
  focus(id: string): void {
    const window = this.get(id)
    if (!window) return
    window.minimized = false
    this.touch(id)
    this.changed()
  }

  minimize(id: string): void {
    const window = this.get(id)
    if (!window || window.minimized) return
    window.minimized = true
    window.maximized = false
    this.changed()
  }

  /** A maximized window fills the desktop; only one can be maximized at a time. */
  toggleMaximize(id: string): void {
    const window = this.get(id)
    if (!window) return
    const next = !window.maximized
    for (const w of this.windows) w.maximized = false
    window.maximized = next
    window.minimized = false
    this.touch(id)
    this.changed()
  }

  /** Focuses the next (or previous) open window in dock order, wrapping around. */
  cycle(step: 1 | -1): void {
    const open = this.windows
    if (open.length === 0) return
    const current = this.focused
    const index = current ? open.indexOf(current) : -1
    const next = open[(index + step + open.length) % open.length] as AppWindow
    this.focus(next.id)
  }

  /** Where every shown window goes in a desktop area of this size. */
  layout(area: { width: number; height: number }): Layout {
    const rects = new Map<string, Rect>()
    const full: Rect = { x: 0, y: 0, width: area.width, height: area.height }
    if (area.width < SINGLE_WINDOW_BELOW) {
      const shown = this.focused
      if (shown) rects.set(shown.id, full)
      return { mode: 'single', rects }
    }
    const shown = this.windows.filter((w) => !w.minimized)
    const maximized = shown.find((w) => w.maximized)
    if (maximized) {
      rects.set(maximized.id, full)
      return { mode: 'tiled', rects }
    }
    // A grid as square as the screen allows: 1 | 2 side by side | 2x2 | 3x2 ...
    const n = shown.length
    if (n === 0) return { mode: 'tiled', rects }
    const wide = area.width >= area.height
    let columns = Math.ceil(Math.sqrt(n))
    let rows = Math.ceil(n / columns)
    if (!wide) [columns, rows] = [rows, columns]
    const cellWidth = (area.width - GAP * (columns - 1)) / columns
    const cellHeight = (area.height - GAP * (rows - 1)) / rows
    shown.forEach((window, i) => {
      const row = Math.floor(i / columns)
      const column = i % columns
      // The last row stretches its windows to use the whole width.
      const inRow = row === rows - 1 ? n - row * columns : columns
      const width = (area.width - GAP * (inRow - 1)) / inRow
      rects.set(window.id, {
        x: Math.round(column * ((inRow === columns ? cellWidth : width) + GAP)),
        y: Math.round(row * (cellHeight + GAP)),
        width: Math.round(inRow === columns ? cellWidth : width),
        height: Math.round(cellHeight),
      })
    })
    return { mode: 'tiled', rects }
  }

  private touch(id: string): void {
    this.focusOrder = [...this.focusOrder.filter((f) => f !== id), id]
  }

  private changed(): void {
    for (const listener of [...this.listeners]) listener()
  }
}
