/**
 * Day 6: "A message from an unregistered frame is rejected", and the other
 * rules of the app bridge, with fake windows so they run everywhere (Node and
 * all three browsers). e2e/apps.e2e.test.ts repeats the key checks with real
 * iframes on a second origin.
 */
import { afterEach, describe, expect, it } from 'vitest'
import type { PhiEvent } from '../src/events/events.ts'
import {
  AppBridge,
  type FrameWindow,
  frameTransport,
  type IncomingMessage,
  type RejectReason,
} from '../src/host/bridge.ts'
import { CoreClient, CoreError } from '../src/host/client.ts'
import { PROTOCOL_VERSION } from '../src/host/protocol.ts'
import { CoreHost } from '../src/host/server.ts'
import { broadcastTransport, type Transport } from '../src/host/transport.ts'
import { openMemoryGraph } from './support/storage.ts'

const SHELL = 'https://phi.example'
const APPS = 'https://tasks.apps.phi.example'

const cleanup: (() => void)[] = []
afterEach(() => {
  for (const fn of cleanup.splice(0).reverse()) fn()
})

let count = 0

/**
 * A pretend page: a shell window with a bridge, and frames that post to it.
 * Messages are cloned and delivered on a later task, as real postMessage does.
 */
async function page() {
  const name = `phi-bridge-${Date.now()}-${count++}-${Math.random()}`
  const transports: Transport[] = []
  const transport = () => {
    const t = broadcastTransport(name)
    transports.push(t)
    return t
  }
  const graph = await openMemoryGraph()
  const host = new CoreHost(graph, transport(), { flushDelayMs: 1 })
  host.permissions.installApp(
    {
      id: 'app:tasks',
      name: 'Tasks',
      version: '1.0.0',
      permissions: { read: ['task'], write: ['task'] },
    },
    { approve: true },
  )

  const shellListeners = new Set<(m: IncomingMessage) => void>()
  const rejected: { reason: RejectReason; message: IncomingMessage }[] = []
  const bridge = new AppBridge({
    transport: transport(),
    listen: (handler) => {
      shellListeners.add(handler)
      return () => shellListeners.delete(handler)
    },
    onReject: (reason, message) => rejected.push({ reason, message }),
  })
  /** A frame at `origin`. Its posts reach the shell; the shell's posts reach it. */
  function frame(origin: string) {
    const listeners = new Set<(m: IncomingMessage) => void>()
    const received: unknown[] = []
    const window: FrameWindow & { location: string } = {
      location: origin,
      postMessage: (message, targetOrigin) => {
        // The browser drops a message whose target origin does not match the frame's.
        if (targetOrigin !== window.location) return
        received.push(message)
        const data = structuredClone(message)
        setTimeout(() => {
          for (const l of listeners) l({ data, source: parent, origin: SHELL })
        }, 0)
      },
    }
    const parent: FrameWindow = {
      postMessage: (message, targetOrigin) => {
        if (targetOrigin !== SHELL) return
        const data = structuredClone(message)
        setTimeout(() => {
          for (const l of shellListeners) l({ data, source: window, origin: window.location })
        }, 0)
      },
    }
    const client = (options: { actor?: string } = {}) => {
      const t = frameTransport(parent, SHELL, (handler) => {
        listeners.add(handler)
        return () => listeners.delete(handler)
      })
      const c = new CoreClient(t, { retryMs: 40, timeoutMs: 400, ...options })
      cleanup.push(() => {
        c.close()
        t.close()
      })
      return c
    }
    /** Posts anything to the shell, as a hostile frame might. */
    const raw = (data: unknown) => parent.postMessage(data, SHELL)
    return { window, client, raw, received }
  }

  cleanup.push(() => {
    bridge.close()
    host.close()
    graph.close()
    for (const t of transports) t.close()
  })
  return { graph, host, bridge, frame, rejected, transport }
}

async function until(check: () => boolean, ms = 2000) {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

describe('app bridge', () => {
  it('serves a mounted frame as its app, whatever actor the frame claims', async () => {
    const { graph, bridge, frame } = await page()
    const tasks = frame(APPS)
    bridge.mount('app:tasks', tasks.window, APPS)
    const client = tasks.client({ actor: 'user' }) // a lie: the bridge writes the actor itself
    await client.hello()
    const task = await client.createItem({ type: 'task', title: 'Through the bridge' })
    expect(task.origin).toBe('app:tasks')
    expect(graph.operations({ target: task.id })[0]?.actor).toBe('app:tasks')
    const error = await client.createItem({ type: 'note', title: 'No grant' }).catch((e) => e)
    expect(error).toBeInstanceOf(CoreError)
    expect(error.code).toBe('permission_denied')
    await expect(client.permissions()).rejects.toMatchObject({ code: 'permission_denied' })
    expect(bridge.mounted()).toEqual(['app:tasks'])
  })

  it('rejects every message from a frame that was never mounted', async () => {
    const { graph, bridge, frame, rejected } = await page()
    bridge.mount('app:tasks', frame(APPS).window, APPS)
    const stranger = frame('https://evil.example')
    const client = stranger.client()
    const error = await client.createItem({ type: 'task', title: 'Sneaky' }).catch((e) => e)
    expect(error).toBeInstanceOf(CoreError)
    expect(error.code).toBe('unregistered_frame')
    expect(rejected.map((r) => r.reason)).toContain('unregistered_frame')
    expect(graph.listItems()).toEqual([])
  })

  it('rejects a mounted frame that now shows another origin', async () => {
    const { graph, bridge, frame, rejected } = await page()
    const tasks = frame(APPS)
    bridge.mount('app:tasks', tasks.window, APPS)
    tasks.window.location = 'https://evil.example' // the frame navigated away
    const error = await tasks
      .client()
      .createItem({ type: 'task', title: 'x' })
      .catch((e) => e)
    expect(error.code).toBe('timeout') // no answer at all for the new origin
    expect(rejected.some((r) => r.reason === 'wrong_origin')).toBe(true)
    expect(graph.listItems()).toEqual([])
  })

  it('rejects malformed messages from a mounted frame', async () => {
    const { bridge, frame, rejected } = await page()
    const tasks = frame(APPS)
    bridge.mount('app:tasks', tasks.window, APPS)
    const base = {
      phi: PROTOCOL_VERSION,
      kind: 'request',
      id: 'r1',
      from: 'f',
      actor: 'x',
      args: [],
    }
    tasks.raw('hello')
    tasks.raw({ ...base, method: 'dropDatabase' })
    tasks.raw({ ...base, method: 'hello', args: 'not a list' })
    tasks.raw({ ...base, method: 'hello', id: 'x'.repeat(500) })
    tasks.raw({ ...base, kind: 'response', method: 'hello' })
    tasks.raw({ ...base, phi: 1, method: 'hello' })
    await until(() => rejected.length === 6)
    expect(rejected.every((r) => r.reason === 'malformed')).toBe(true)
  })

  it('sends a frame only its own answers and the events its app may see', async () => {
    const { graph, bridge, frame, host } = await page()
    host.permissions.installApp(
      {
        id: 'app:notes',
        name: 'Notes',
        version: '1.0.0',
        permissions: { read: ['note'], write: ['note'] },
      },
      { approve: true },
    )
    const tasks = frame(APPS)
    const notes = frame('https://notes.apps.phi.example')
    bridge.mount('app:tasks', tasks.window, APPS)
    bridge.mount('app:notes', notes.window, 'https://notes.apps.phi.example')
    const taskClient = tasks.client()
    const noteClient = notes.client()
    const taskEvents: PhiEvent[] = []
    const noteEvents: PhiEvent[] = []
    taskClient.subscribe({}, (e) => taskEvents.push(...e))
    noteClient.subscribe({}, (e) => noteEvents.push(...e))
    await Promise.all([taskClient.hello(), noteClient.hello()])

    const task = await taskClient.createItem({ type: 'task', title: 'T' })
    const note = await noteClient.createItem({ type: 'note', title: 'N' })
    graph.createItem({ type: 'person', title: 'P', props: { name: 'P' } })
    await until(() => taskEvents.length === 1 && noteEvents.length === 1)
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(taskEvents.map((e) => e.id)).toEqual([task.id])
    expect(noteEvents.map((e) => e.id)).toEqual([note.id])
    // Every message a frame received was addressed to its own origin and carried no audience.
    expect(tasks.received.every((m) => !JSON.stringify(m).includes(note.id))).toBe(true)
    expect(tasks.received.every((m) => (m as { audience?: string }).audience === undefined)).toBe(
      true,
    )
  })

  it('stops serving a frame once it is unmounted, and when the bridge closes', async () => {
    const { bridge, frame, rejected } = await page()
    const tasks = frame(APPS)
    const mounted = bridge.mount('app:tasks', tasks.window, APPS)
    const client = tasks.client()
    await client.hello()
    mounted.unmount()
    mounted.unmount() // twice is fine
    const error = await client.listItems().catch((e) => e)
    expect(error.code).toBe('unregistered_frame')
    expect(rejected.at(-1)?.reason).toBe('unregistered_frame')
    bridge.mount('app:tasks', tasks.window, APPS)
    expect((await client.listItems()).length).toBe(0)
    bridge.close()
    expect((await client.listItems().catch((e) => e)).code).toBe('timeout')
  })

  it('refuses to mount with a loose origin, a bad app id, or twice', async () => {
    const { bridge, frame } = await page()
    const f = frame(APPS)
    expect(() => bridge.mount('app:tasks', f.window, '*')).toThrow()
    expect(() => bridge.mount('app:tasks', f.window, 'null')).toThrow()
    expect(() => bridge.mount('app:tasks', f.window, `${APPS}/path`)).toThrow()
    expect(() => bridge.mount('user', f.window, APPS)).toThrow()
    bridge.mount('app:tasks', f.window, APPS)
    expect(() => bridge.mount('app:tasks', f.window, APPS)).toThrow()
    expect(() => frameTransport(f.window, '*', () => () => {})).toThrow()
  })

  it('ignores messages to the frame from anyone but the shell', async () => {
    const listeners = new Set<(m: IncomingMessage) => void>()
    const parent: FrameWindow = { postMessage: () => {} }
    const t = frameTransport(parent, SHELL, (handler) => {
      listeners.add(handler)
      return () => listeners.delete(handler)
    })
    const got: unknown[] = []
    const stop = t.listen((m) => got.push(m))
    for (const l of listeners) l({ data: 'from shell', source: parent, origin: SHELL })
    for (const l of listeners)
      l({ data: 'other origin', source: parent, origin: 'https://evil.example' })
    for (const l of listeners) l({ data: 'other window', source: {}, origin: SHELL })
    stop()
    t.close()
    expect(got).toEqual(['from shell'])
  })
})
