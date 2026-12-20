/**
 * Day 5: the Core host, its clients, and leader election, over a real
 * BroadcastChannel and real Web Locks (both exist in Node 24+ and in all three
 * browsers). The real multi-tab and multi-frame checks run in actual browser
 * tabs in e2e/tabs.e2e.test.ts; these tests pin down the rules underneath.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PhiEvent } from '../src/events/events.ts'
import { Graph } from '../src/graph/graph.ts'
import { CoreClient, CoreError } from '../src/host/client.ts'
import { serveAsLeader } from '../src/host/leader.ts'
import { isMessage, PROTOCOL_VERSION } from '../src/host/protocol.ts'
import { CoreHost } from '../src/host/server.ts'
import { broadcastTransport, type Transport } from '../src/host/transport.ts'
import type { StoragePort } from '../src/storage/port.ts'
import { openMemoryGraph, openMemoryStorage } from './support/storage.ts'

const cleanup: (() => void)[] = []
afterEach(() => {
  for (const fn of cleanup.splice(0).reverse()) fn()
})

let channelCount = 0
/** A fresh channel name per test, so tests never hear each other. */
function channel(): string {
  return `phi-test-${Date.now()}-${channelCount++}-${Math.random()}`
}

function transport(name: string): Transport {
  const t = broadcastTransport(name)
  cleanup.push(() => t.close())
  return t
}

function client(name: string, options: ConstructorParameters<typeof CoreClient>[1] = {}) {
  const c = new CoreClient(transport(name), { retryMs: 50, ...options })
  cleanup.push(() => c.close())
  return c
}

async function hostOn(name: string, graph?: Graph, wrap?: (t: Transport) => Transport) {
  const g = graph ?? (await openMemoryGraph())
  const t = transport(name)
  const host = new CoreHost(g, wrap ? wrap(t) : t, { flushDelayMs: 1 })
  cleanup.push(() => {
    host.close()
    if (!graph) g.close()
  })
  return host
}

describe('Core host and client', () => {
  it('serves reads and writes to a client in another context', async () => {
    const name = channel()
    const host = await hostOn(name)
    // Day 6: an app needs approved grants before it may touch anything.
    host.permissions.installApp(
      {
        id: 'app:notes',
        name: 'Notes',
        version: '1.0.0',
        permissions: {
          read: ['note', 'person', 'task'],
          write: ['note', 'person', 'task'],
          links: ['mentions'],
        },
      },
      { approve: true },
    )
    const c = client(name, { actor: 'app:notes' })
    const hello = await c.hello()
    expect(hello).toEqual({ protocol: PROTOCOL_VERSION, leaderId: host.leaderId, lastSeq: 0 })

    const rahul = await c.createItem({ type: 'person', title: 'Rahul', props: { name: 'Rahul' } })
    const note = await c.createItem({ type: 'note', title: 'Call notes' })
    await c.addLink(note.id, 'mentions', rahul.id)
    await c.updateItem(note.id, { title: 'Acme call notes' })
    expect((await c.getItem(note.id))?.title).toBe('Acme call notes')
    expect(await c.getItem('missing')).toBeNull()
    expect((await c.listItems({ type: 'person' })).map((i) => i.title)).toEqual(['Rahul'])
    expect((await c.search('acme')).map((h) => h.item.id)).toEqual([note.id])
    expect((await c.linksOf(rahul.id)).map((l) => l.label)).toEqual(['mentioned in'])
    expect((await c.linksOf(rahul.id, 'about')).length).toBe(0)
    // Writes are logged with the client's actor.
    expect(host.graph.operations().every((op) => op.actor === 'app:notes')).toBe(true)

    const del = await c.createItem({ type: 'task', title: 'Temp' })
    await c.deleteItem(del.id)
    const links = await c.linksOf(note.id)
    await c.removeLink(links[0]?.link.id ?? '')
    const batch = host.graph.operations({ target: del.id }).at(-1)?.batchId ?? ''
    await c.undo(batch)
    expect((await c.getItem(del.id))?.deleted).toBe(false)
  })

  it('returns the graph error code and message when a write is refused', async () => {
    const name = channel()
    await hostOn(name)
    const c = client(name)
    const error = await c
      .createItem({ type: 'task', title: 'Bad', props: { status: 'finished' as never } })
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(CoreError)
    expect(error).toMatchObject({ code: 'invalid_props' })
    await expect(c.call('dropTables' as never)).rejects.toMatchObject({ code: 'invalid_type' })
  })

  it('broadcasts committed changes as events to every client, each with its own filter', async () => {
    const name = channel()
    await hostOn(name)
    const writer = client(name)
    const reader = client(name)
    await reader.hello()
    const tasks: PhiEvent[] = []
    const everything: PhiEvent[] = []
    reader.subscribe({ itemTypes: ['task'] }, (e) => tasks.push(...e))
    reader.subscribe({}, (e) => everything.push(...e))
    await writer.createItem({ type: 'note', title: 'N' })
    const task = await writer.createItem({ type: 'task', title: 'T' })
    await vi.waitFor(() => expect(everything).toHaveLength(2))
    expect(tasks.map((e) => e.id)).toEqual([task.id])
  })

  it('applies a write once when its answer is lost and the client resends it', async () => {
    const name = channel()
    let dropped = 0
    const host = await hostOn(name, undefined, (t) => ({
      ...t,
      post: (message) => {
        // Lose the first two answers, as if the leader died before replying.
        if (isMessage(message) && message.kind === 'response' && dropped < 2) {
          dropped++
          return
        }
        t.post(message)
      },
    }))
    const c = client(name)
    const item = await c.createItem({ type: 'note', title: 'Exactly once' })
    expect(dropped).toBe(2)
    expect(host.graph.listItems().map((i) => i.id)).toEqual([item.id])
    expect(host.graph.operations()).toHaveLength(1)
  })

  it('ignores messages from another protocol version or of the wrong shape', async () => {
    const name = channel()
    const host = await hostOn(name)
    const raw = transport(name)
    raw.post({
      phi: 999,
      kind: 'request',
      id: 'x',
      from: 'y',
      actor: 'user',
      method: 'createItem',
      args: [{ type: 'note', title: 'Old' }],
    })
    raw.post('hello')
    raw.post(null)
    const c = client(name)
    await c.hello()
    expect(host.graph.listItems()).toEqual([])
    expect(isMessage({ phi: PROTOCOL_VERSION, kind: 'nope' })).toBe(false)
  })

  it('gives up with a timeout error when no Core answers', async () => {
    const c = client(channel(), { retryMs: 10, timeoutMs: 60 })
    await expect(c.hello()).rejects.toMatchObject({ code: 'timeout' })
  })

  it('rejects waiting requests when the client closes', async () => {
    const c = new CoreClient(transport(channel()))
    const waiting = c.hello()
    c.close()
    await expect(waiting).rejects.toMatchObject({ code: 'closed' })
  })

  it('a new leader triggers catch-up: events committed while no Core was broadcasting are delivered once', async () => {
    const name = channel()
    const storage = await openMemoryStorage()
    const disk: StoragePort = { ...storage, close: () => {} }
    cleanup.push(() => storage.close())
    const graph = Graph.open(disk)

    let dead = false
    const first = await hostOn(name, graph, (t) => ({
      ...t,
      post: (message) => {
        if (!dead) t.post(message)
      },
      listen: (handler) => t.listen((message) => (dead ? undefined : handler(message))),
    }))
    const c = client(name)
    await c.hello()
    const got: PhiEvent[] = []
    c.subscribe({}, (e) => got.push(...e))
    await c.createItem({ type: 'note', title: 'Seen live' })
    await vi.waitFor(() => expect(got).toHaveLength(1))

    // The leader commits two writes, then its tab dies before it broadcasts them.
    dead = true
    first.graph.createItem({ type: 'note', title: 'Missed 1' })
    first.graph.createItem({ type: 'note', title: 'Missed 2' })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(got).toHaveLength(1)

    // The next leader opens the same database and announces itself.
    await hostOn(name, Graph.open(disk))
    await vi.waitFor(() => expect(got).toHaveLength(3))
    expect(new Set(got.map((e) => e.seq)).size).toBe(3)
    const after = await c.createItem({ type: 'note', title: 'Live again' })
    await vi.waitFor(() => expect(got.at(-1)?.id).toBe(after.id))
    expect(got).toHaveLength(4)
  })
})

describe('Day 5 check: closing the leader hands the Core to another tab without data loss', () => {
  it('elects one leader; when it stops, the next takes over and every write lands exactly once', async () => {
    const name = channel()
    const lockName = `${name}-lock`
    const storage = await openMemoryStorage()
    const disk: StoragePort = { ...storage, close: () => {} } // the shared "OPFS file"
    cleanup.push(() => storage.close())

    const leaders: string[] = []
    const tabs = ['tab-a', 'tab-b', 'tab-c'].map((tab) => {
      const controller = new AbortController()
      const done = serveAsLeader({
        open: async () => Graph.open(disk),
        transport: () => broadcastTransport(name),
        lockName,
        leaderId: tab,
        flushDelayMs: 1,
        signal: controller.signal,
        onLeader: (host) => leaders.push(host.leaderId),
      })
      return { tab, controller, done }
    })
    cleanup.push(() => {
      for (const t of tabs) t.controller.abort()
    })

    const c = client(name)
    const hello = await c.hello()
    expect(hello.leaderId).toBe('tab-a')
    const got: PhiEvent[] = []
    c.subscribe({}, (e) => got.push(...e))

    // Writes in flight while the leader tab closes.
    const before = await Promise.all(
      Array.from({ length: 20 }, (_, i) => c.createItem({ type: 'task', title: `Before ${i}` })),
    )
    const during = Array.from({ length: 20 }, (_, i) =>
      c.createItem({ type: 'task', title: `During ${i}` }),
    )
    tabs[0]?.controller.abort()
    await tabs[0]?.done
    const duringItems = await Promise.all(during)
    const after = await c.createItem({ type: 'task', title: 'After' })

    expect(leaders).toEqual(['tab-a', 'tab-b'])
    expect((await c.hello()).leaderId).toBe('tab-b')
    const titles = (await c.listItems({ type: 'task', limit: 1000 })).map((i) => i.title)
    expect(titles).toHaveLength(41)
    expect(new Set(titles).size).toBe(41)
    expect([...before, ...duringItems, after].every((i) => titles.includes(i.title))).toBe(true)
    await vi.waitFor(() => expect(got).toHaveLength(41))
    expect(new Set(got.map((e) => e.id)).size).toBe(41)

    // A tab that is still waiting can stop cleanly too.
    tabs[2]?.controller.abort()
    await tabs[2]?.done
  })

  it('retries opening while the previous leader still holds the database', async () => {
    const name = channel()
    const storage = await openMemoryStorage()
    cleanup.push(() => storage.close())
    let attempts = 0
    const controller = new AbortController()
    cleanup.push(() => controller.abort())
    const ready = new Promise<CoreHost>((resolve) => {
      void serveAsLeader({
        open: async () => {
          attempts++
          if (attempts < 3) throw new Error('NoModificationAllowedError: file is locked')
          return Graph.open({ ...storage, close: () => {} })
        },
        transport: () => broadcastTransport(name),
        lockName: `${name}-lock`,
        signal: controller.signal,
        onLeader: resolve,
      })
    })
    const host = await ready
    expect(attempts).toBe(3)
    expect(host.graph.lastSeq()).toBe(0)
  })
})
