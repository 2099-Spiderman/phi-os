import { describe, expect, it, vi } from 'vitest'
import { GAP, SINGLE_WINDOW_BELOW, WindowManager } from '../src/windows.ts'

const desktop = { width: 1200, height: 800 }

function withWindows(n: number) {
  const wm = new WindowManager()
  const ids = Array.from({ length: n }, (_, i) => wm.open(`app:a${i}`, `A${i}`).id)
  return { wm, ids }
}

describe('WindowManager: windows and focus', () => {
  it('opens windows with unique ids and focuses the newest', () => {
    const { wm, ids } = withWindows(3)
    expect(new Set(ids).size).toBe(3)
    expect(wm.focused?.id).toBe(ids[2])
    expect(wm.list().map((w) => w.id)).toEqual(ids)
  })

  it('lets one app open several windows', () => {
    const wm = new WindowManager()
    const a = wm.open('app:welcome', 'Welcome')
    const b = wm.open('app:welcome', 'Welcome')
    expect(a.id).not.toBe(b.id)
    expect(wm.list()).toHaveLength(2)
  })

  it('closing the focused window focuses the one used before it, not the neighbour', () => {
    const { wm, ids } = withWindows(3)
    wm.focus(ids[0] as string)
    wm.focus(ids[2] as string)
    wm.close(ids[2] as string)
    expect(wm.focused?.id).toBe(ids[0])
  })

  it('a minimized window loses focus and comes back when focused', () => {
    const { wm, ids } = withWindows(2)
    wm.minimize(ids[1] as string)
    expect(wm.focused?.id).toBe(ids[0])
    wm.focus(ids[1] as string)
    expect(wm.get(ids[1] as string)?.minimized).toBe(false)
    expect(wm.focused?.id).toBe(ids[1])
  })

  it('nothing has focus when every window is minimized', () => {
    const { wm, ids } = withWindows(2)
    for (const id of ids) wm.minimize(id)
    expect(wm.focused).toBeUndefined()
  })

  it('only one window is maximized at a time, and minimizing un-maximizes', () => {
    const { wm, ids } = withWindows(2)
    wm.toggleMaximize(ids[0] as string)
    wm.toggleMaximize(ids[1] as string)
    expect(
      wm
        .list()
        .filter((w) => w.maximized)
        .map((w) => w.id),
    ).toEqual([ids[1]])
    wm.toggleMaximize(ids[1] as string)
    expect(wm.list().some((w) => w.maximized)).toBe(false)
    wm.toggleMaximize(ids[0] as string)
    wm.minimize(ids[0] as string)
    expect(wm.get(ids[0] as string)?.maximized).toBe(false)
  })

  it('cycles through windows in dock order, both ways, wrapping around', () => {
    const { wm, ids } = withWindows(3)
    wm.cycle(1)
    expect(wm.focused?.id).toBe(ids[0])
    wm.cycle(-1)
    expect(wm.focused?.id).toBe(ids[2])
    wm.cycle(-1)
    expect(wm.focused?.id).toBe(ids[1])
    new WindowManager().cycle(1) // no windows: nothing happens
  })

  it('tells listeners about each change, and stops when asked', () => {
    const wm = new WindowManager()
    const listener = vi.fn()
    const stop = wm.onChange(listener)
    const { id } = wm.open('app:a', 'A')
    wm.focus(id)
    wm.minimize(id)
    wm.minimize(id) // already minimized: no change
    wm.close('w404') // unknown: no change
    expect(listener).toHaveBeenCalledTimes(3)
    stop()
    wm.close(id)
    expect(listener).toHaveBeenCalledTimes(3)
  })

  it('ignores ids it does not know', () => {
    const wm = new WindowManager()
    wm.focus('nope')
    wm.toggleMaximize('nope')
    wm.minimize('nope')
    expect(wm.list()).toHaveLength(0)
  })
})

describe('WindowManager: layout', () => {
  it('one window fills the desktop', () => {
    const { wm, ids } = withWindows(1)
    expect(wm.layout(desktop).rects.get(ids[0] as string)).toEqual({ x: 0, y: 0, ...desktop })
  })

  it('two windows sit side by side on a wide screen, with a gap', () => {
    const { wm, ids } = withWindows(2)
    const { rects, mode } = wm.layout(desktop)
    expect(mode).toBe('tiled')
    const width = (desktop.width - GAP) / 2
    expect(rects.get(ids[0] as string)).toEqual({ x: 0, y: 0, width, height: 800 })
    expect(rects.get(ids[1] as string)).toEqual({ x: width + GAP, y: 0, width, height: 800 })
  })

  it('two windows stack on a tall screen', () => {
    const { wm, ids } = withWindows(2)
    const { rects } = wm.layout({ width: 800, height: 1200 })
    expect(rects.get(ids[0] as string)?.width).toBe(800)
    expect(rects.get(ids[1] as string)?.y).toBeGreaterThan(0)
  })

  it('three windows: two on top, the last row stretched to the full width', () => {
    const { wm, ids } = withWindows(3)
    const { rects } = wm.layout(desktop)
    expect(rects.get(ids[2] as string)).toMatchObject({ x: 0, width: desktop.width })
    expect(rects.get(ids[1] as string)?.y).toBe(0)
  })

  it('tiles never overlap and never leave the desktop, for 1 to 9 windows', () => {
    for (let n = 1; n <= 9; n++) {
      const { wm } = withWindows(n)
      const rects = [...wm.layout(desktop).rects.values()]
      expect(rects).toHaveLength(n)
      for (const r of rects) {
        expect(r.x).toBeGreaterThanOrEqual(0)
        expect(r.y).toBeGreaterThanOrEqual(0)
        expect(r.x + r.width).toBeLessThanOrEqual(desktop.width + 1)
        expect(r.y + r.height).toBeLessThanOrEqual(desktop.height + 1)
      }
      for (const [i, a] of rects.entries()) {
        for (const b of rects.slice(i + 1)) {
          const apart =
            a.x + a.width <= b.x ||
            b.x + b.width <= a.x ||
            a.y + a.height <= b.y ||
            b.y + b.height <= a.y
          expect(apart, `${n} windows: ${JSON.stringify([a, b])}`).toBe(true)
        }
      }
    }
  })

  it('leaves minimized windows out, and a maximized window fills the desktop alone', () => {
    const { wm, ids } = withWindows(3)
    wm.minimize(ids[0] as string)
    expect([...wm.layout(desktop).rects.keys()]).toEqual([ids[1], ids[2]])
    wm.toggleMaximize(ids[1] as string)
    const { rects } = wm.layout(desktop)
    expect([...rects.keys()]).toEqual([ids[1]])
    expect(rects.get(ids[1] as string)).toEqual({ x: 0, y: 0, ...desktop })
  })

  it(`below ${SINGLE_WINDOW_BELOW} px shows only the focused window, full screen`, () => {
    const { wm, ids } = withWindows(3)
    wm.focus(ids[0] as string)
    const phone = { width: 390, height: 780 }
    const { mode, rects } = wm.layout(phone)
    expect(mode).toBe('single')
    expect([...rects.entries()]).toEqual([[ids[0], { x: 0, y: 0, ...phone }]])
    expect(wm.layout({ width: SINGLE_WINDOW_BELOW, height: 600 }).mode).toBe('tiled')
  })

  it('an empty desktop has nothing to place', () => {
    expect(new WindowManager().layout(desktop).rects.size).toBe(0)
    expect(new WindowManager().layout({ width: 300, height: 600 }).rects.size).toBe(0)
  })
})
