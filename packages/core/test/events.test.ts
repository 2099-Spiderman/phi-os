/**
 * Day 5 acceptance tests for the event bus. Each describe block names the
 * Day 2 check it proves. Runs on node:sqlite and on sqlite-wasm in Chromium,
 * Firefox and WebKit.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EventBus } from '../src/events/bus.ts'
import { eventsFromOperations, matches, type PhiEvent } from '../src/events/events.ts'
import type { Graph } from '../src/graph/graph.ts'
import { openMemoryGraph } from './support/storage.ts'

const open: Graph[] = []
async function setup(flushDelayMs = 1) {
  const graph = await openMemoryGraph()
  open.push(graph)
  const bus = new EventBus(graph, { flushDelayMs })
  const deliveries: PhiEvent[][] = []
  bus.subscribe({}, (events) => deliveries.push(events))
  return { graph, bus, deliveries, all: () => deliveries.flat() }
}

afterEach(() => {
  for (const graph of open.splice(0)) graph.close()
})

/** Waits until the bus has had a chance to flush. */
const settle = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms))

describe('event shape (Day 2 "Event shape")', () => {
  it('turns each kind of write into one typed event that carries ids, not data', async () => {
    const { graph, bus, all } = await setup()
    const rahul = graph.createItem({ type: 'person', title: 'Rahul', props: { name: 'Rahul' } })
    const note = graph.createItem({ type: 'note', title: 'Call notes' })
    const link = graph.addLink(note.id, 'mentions', rahul.id)
    graph.updateItem(note.id, { title: 'Acme call notes', props: { text: 'hello' } })
    graph.removeLink(link.id)
    graph.deleteItem(note.id)
    bus.flush()

    const events = all()
    expect(events.map((e) => e.topic)).toEqual([
      'item.created',
      'item.created',
      'link.added',
      'item.updated',
      'link.removed',
      'item.deleted',
    ])
    expect(events[0]).toMatchObject({ itemType: 'person', id: rahul.id, actor: 'user' })
    expect(events[2]?.link).toEqual({
      name: 'mentions',
      fromId: note.id,
      toId: rahul.id,
      fromType: 'note',
      toType: 'person',
    })
    // Several fields changed in one write: one event listing them all.
    expect(events[3]).toMatchObject({
      id: note.id,
      changedFields: ['title', 'props.text'],
    })
    // Ids only: no titles or props travel in events.
    expect(JSON.stringify(events)).not.toContain('Acme call notes')
    for (const event of events) {
      expect(typeof event.batchId).toBe('string')
      expect(event.hlc).toMatch(/^\d/)
    }
  })

  it('tags every event of a batch with the batch actor and id', async () => {
    const { graph, bus, all } = await setup()
    const { batchId } = graph.batch('app:tasks', () => {
      const task = graph.createItem({ type: 'task', title: 'Send pricing' })
      const rahul = graph.createItem({ type: 'person', title: 'Rahul', props: { name: 'Rahul' } })
      graph.addLink(task.id, 'assigned_to', rahul.id)
    })
    bus.flush()
    expect(all()).toHaveLength(3)
    for (const event of all()) expect(event).toMatchObject({ actor: 'app:tasks', batchId })
  })

  it('reports an undone delete as an update of the deleted field, and a restored link as added', async () => {
    const { graph, bus, all } = await setup()
    const note = graph.createItem({ type: 'note', title: 'N' })
    const person = graph.createItem({ type: 'person', title: 'P', props: { name: 'P' } })
    const link = graph.addLink(note.id, 'mentions', person.id)
    const { batchId } = graph.batch('user', () => {
      graph.removeLink(link.id)
      graph.deleteItem(note.id)
    })
    bus.flush()
    const seen = all().length
    graph.undo(batchId)
    bus.flush()
    const undone = all().slice(seen)
    expect(undone.map((e) => [e.topic, e.changedFields ?? null])).toEqual([
      ['item.updated', ['deleted']],
      ['link.added', null],
    ])
  })
})

describe('filters', () => {
  it('filters by topic, topic family, item type (either link end) and id', async () => {
    const { graph, bus } = await setup()
    const got: Record<string, string[]> = { notes: [], links: [], created: [], rahul: [] }
    const rahul = graph.createItem({ type: 'person', title: 'Rahul', props: { name: 'Rahul' } })
    bus.subscribe({ itemTypes: ['note'] }, (e) => got.notes?.push(...e.map((x) => x.topic)))
    bus.subscribe({ topics: ['link.*'] }, (e) => got.links?.push(...e.map((x) => x.topic)))
    bus.subscribe({ topics: ['item.created'] }, (e) =>
      got.created?.push(...e.map((x) => x.itemType)),
    )
    bus.subscribe({ ids: [rahul.id] }, (e) => got.rahul?.push(...e.map((x) => x.topic)))
    bus.flush() // rahul was created before these subscriptions' flush; it is delivered now
    const note = graph.createItem({ type: 'note', title: 'N' })
    graph.addLink(note.id, 'mentions', rahul.id)
    graph.createItem({ type: 'task', title: 'T' })
    bus.flush()
    expect(got.notes).toEqual(['item.created', 'link.added'])
    expect(got.links).toEqual(['link.added'])
    expect(got.created).toEqual(['person', 'note', 'task'])
    expect(got.rahul).toEqual(['item.created', 'link.added'])
  })

  it('matches() treats an empty filter as everything', () => {
    const event: PhiEvent = {
      topic: 'item.created',
      itemType: 'task',
      id: 'x',
      actor: 'user',
      batchId: 'b',
      hlc: '0',
      seq: 1,
    }
    expect(matches({}, event)).toBe(true)
    expect(matches({ topics: [], itemTypes: [], ids: [] }, event)).toBe(true)
    expect(matches({ topics: ['link.*'] }, event)).toBe(false)
  })

  it('stops delivering after unsubscribe', async () => {
    const { graph, bus } = await setup()
    const handler = vi.fn()
    const unsubscribe = bus.subscribe({}, handler)
    graph.createItem({ type: 'note', title: 'One' })
    bus.flush()
    unsubscribe()
    graph.createItem({ type: 'note', title: 'Two' })
    bus.flush()
    expect(handler).toHaveBeenCalledTimes(1)
  })
})

describe('Day 5 check: events fire only after commit; a rolled-back write emits nothing', () => {
  it('emits nothing for a batch that throws', async () => {
    const { graph, bus, all } = await setup()
    expect(() =>
      graph.batch('user', () => {
        graph.createItem({ type: 'note', title: 'Never kept' })
        graph.createItem({ type: 'task', title: 'Bad', props: { status: 'finished' as never } })
      }),
    ).toThrow()
    bus.flush()
    await settle()
    expect(all()).toEqual([])
  })

  it('emits nothing for a write refused by validation', async () => {
    const { graph, bus, all } = await setup()
    expect(() =>
      graph.createItem({ type: 'person', title: 'X', props: { name: 'X', emails: ['nope'] } }),
    ).toThrow()
    bus.flush()
    expect(all()).toEqual([])
  })

  it('never delivers from inside an open batch, even if flushed by force', async () => {
    const { graph, bus, all } = await setup()
    expect(() =>
      graph.batch('user', () => {
        graph.createItem({ type: 'note', title: 'Uncommitted' })
        bus.flush() // would see the uncommitted row on the same connection, so it must wait
        expect(all()).toEqual([])
        throw new Error('roll back')
      }),
    ).toThrow('roll back')
    await settle()
    bus.flush()
    expect(all()).toEqual([])
    graph.batch('user', () => {
      graph.createItem({ type: 'note', title: 'Committed' })
      bus.flush()
    })
    expect(all()).toEqual([])
    await settle()
    expect(all().map((e) => e.topic)).toEqual(['item.created'])
  })

  it('a commit listener sees the batch only after its data is readable', async () => {
    const graph = await openMemoryGraph()
    open.push(graph)
    const seen: string[] = []
    graph.onCommit(({ batchId, lastSeq }) => {
      seen.push(`${batchId}:${lastSeq}:${graph.listItems().length}`)
    })
    const { batchId } = graph.batch('user', () => {
      graph.createItem({ type: 'note', title: 'A' })
      graph.createItem({ type: 'note', title: 'B' })
    })
    expect(seen).toEqual([`${batchId}:2:2`])
  })

  it('keeps the commit even if a commit listener throws', async () => {
    const graph = await openMemoryGraph()
    open.push(graph)
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    graph.onCommit(() => {
      throw new Error('listener bug')
    })
    graph.createItem({ type: 'note', title: 'Still here' })
    expect(graph.listItems()).toHaveLength(1)
    expect(error).toHaveBeenCalled()
    error.mockRestore()
  })
})

describe('Day 5 check: events for one item arrive in order; a burst of 500 writes is coalesced without dropping any', () => {
  it('delivers 500 writes made in one go as one delivery with all 500 events, in order', async () => {
    const { graph, deliveries, all } = await setup(16)
    for (let i = 0; i < 500; i++) graph.createItem({ type: 'message', ...message(i) })
    await settle(60)
    expect(deliveries).toHaveLength(1)
    expect(all()).toHaveLength(500)
    const seqs = all().map((e) => e.seq)
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b))
    expect(new Set(all().map((e) => e.id)).size).toBe(500)
  })

  it('delivers bursts larger than one log page (2,500 writes) without dropping any', async () => {
    const { graph, bus, all } = await setup()
    graph.batch('conn:gmail', () => {
      for (let i = 0; i < 2500; i++) graph.createItem({ type: 'message', ...message(i) })
    })
    bus.flush()
    expect(all()).toHaveLength(2500)
  })

  it('delivers 200 updates to one item in the order they happened', async () => {
    const { graph, bus, all } = await setup()
    const task = graph.createItem({ type: 'task', title: 'v0' })
    for (let i = 1; i <= 200; i++) {
      graph.updateItem(task.id, { title: `v${i}` })
      if (i % 37 === 0) bus.flush() // split across several deliveries
    }
    bus.flush()
    const updates = all().filter((e) => e.id === task.id && e.topic === 'item.updated')
    expect(updates).toHaveLength(200)
    const hlcs = updates.map((e) => e.hlc)
    expect(hlcs).toEqual([...hlcs].sort())
    expect(new Set(hlcs).size).toBe(200)
  })

  it('keeps delivering to other subscribers when one throws', async () => {
    const { graph, bus } = await setup()
    const errors: unknown[] = []
    const quiet = new EventBus(graph, { flushDelayMs: 1, onError: (e) => errors.push(e) })
    const got: number[] = []
    quiet.subscribe({}, () => {
      throw new Error('bad subscriber')
    })
    quiet.subscribe({}, (events) => got.push(events.length))
    graph.createItem({ type: 'note', title: 'N' })
    quiet.flush()
    bus.flush()
    expect(got).toEqual([1])
    expect(errors).toHaveLength(1)
    quiet.close()
  })

  it('delivers pending events on close, then stops', async () => {
    const { graph, bus, all } = await setup(10_000)
    graph.createItem({ type: 'note', title: 'Before close' })
    bus.close()
    expect(all()).toHaveLength(1)
    graph.createItem({ type: 'note', title: 'After close' })
    bus.flush()
    await settle()
    expect(all()).toHaveLength(1)
    bus.close() // closing twice is harmless
  })

  it('starts after the existing log: a new bus does not replay history', async () => {
    const graph = await openMemoryGraph()
    open.push(graph)
    graph.createItem({ type: 'note', title: 'Old' })
    const bus = new EventBus(graph, { flushDelayMs: 1 })
    const got: PhiEvent[] = []
    bus.subscribe({}, (e) => got.push(...e))
    expect(bus.lastSeq).toBe(1)
    graph.createItem({ type: 'note', title: 'New' })
    bus.flush()
    expect(got).toHaveLength(1)
    bus.close()
  })
})

describe('Day 5 check (in-process part): a write reaches a subscriber in under 100 ms', () => {
  it('p95 latency over 1,000 writes, write to delivery, with the default 16 ms coalescing', async () => {
    const graph = await openMemoryGraph()
    open.push(graph)
    const bus = new EventBus(graph)
    const latencies: number[] = []
    let resolveNext: (() => void) | undefined
    let start = 0
    bus.subscribe({ topics: ['item.created'] }, () => {
      latencies.push(performance.now() - start)
      resolveNext?.()
    })
    for (let i = 0; i < 1000; i++) {
      const delivered = new Promise<void>((resolve) => {
        resolveNext = resolve
      })
      start = performance.now()
      graph.createItem({ type: 'task', title: `Task ${i}` })
      await delivered
    }
    bus.close()
    const p95 = percentile(latencies, 95)
    console.info(
      `[bench events ${runtimeName()}] in-process write to delivery p95 ${p95.toFixed(1)} ms`,
    )
    expect(latencies).toHaveLength(1000)
    expect(p95).toBeLessThan(100)
  }, 120_000)
})

describe('eventsFromOperations', () => {
  it('skips operations with no known item (defensive)', () => {
    expect(
      eventsFromOperations([
        {
          seq: 1,
          opId: 'o',
          hlc: '1',
          actor: 'user',
          kind: 'link.add',
          target: 'l',
          field: null,
          before: null,
          after: null,
          batchId: 'b',
          itemType: 'note',
          link: null,
        },
        {
          seq: 2,
          opId: 'p',
          hlc: '2',
          actor: 'user',
          kind: 'item.create',
          target: 'i',
          field: null,
          before: null,
          after: null,
          batchId: 'b',
          itemType: null,
          link: null,
        },
      ]),
    ).toEqual([])
  })
})

function message(i: number) {
  return {
    title: `Imported message ${i}`,
    props: {
      channel: 'email' as const,
      sent_at: '2026-12-14T09:00:00Z',
      snippet: `Message number ${i}`,
    },
  }
}

export function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] ?? 0
}

function runtimeName(): string {
  const nav = globalThis.navigator as Navigator | undefined
  if (
    typeof (globalThis as { process?: unknown }).process === 'object' &&
    !('document' in globalThis)
  )
    return 'node'
  const ua = nav?.userAgent ?? ''
  if (ua.includes('Firefox')) return 'firefox'
  if (ua.includes('Chrome')) return 'chromium'
  return 'webkit'
}
