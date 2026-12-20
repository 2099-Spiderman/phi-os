/**
 * Day 4 acceptance tests for the data graph. Each describe block names the
 * Day 2 acceptance check it proves. Runs on node:sqlite and on sqlite-wasm in
 * Chromium, Firefox and WebKit.
 */
import { describe, expect, it } from 'vitest'
import { Graph, GraphError, type Item, type Json } from '../src/graph/graph.ts'
import { migrate, migrations } from '../src/graph/schema.ts'
import type { ItemType } from '../src/graph/types.ts'
import { failingOn, openMemoryGraph, openMemoryStorage } from './support/storage.ts'

const HASH = 'a'.repeat(64)

/** One valid example of each of the six types. */
const examples: { type: ItemType; title: string; props: Record<string, Json> }[] = [
  {
    type: 'person',
    title: 'Rahul',
    props: { name: 'Rahul Mehta', emails: ['rahul@acme.test'], org: 'Acme' },
  },
  { type: 'note', title: 'Call notes, 15 Dec', props: {} },
  { type: 'task', title: 'Send pricing to Rahul', props: { due: '2026-12-19', priority: 'high' } },
  {
    type: 'event',
    title: 'Acme pricing call',
    props: {
      start: '2026-12-15T10:00:00+05:30',
      end: '2026-12-15T10:30:00+05:30',
      location: 'Zoom',
    },
  },
  {
    type: 'file',
    title: 'Acme pricing deck.pdf',
    props: { mime: 'application/pdf', size: 52_000, hash: HASH, blob_ref: HASH },
  },
  {
    type: 'message',
    title: 'Re: pricing',
    props: {
      channel: 'email',
      sent_at: '2026-12-14T09:00:00Z',
      snippet: 'Can you send the pricing deck?',
    },
  },
]

/** One invalid props example per type, with the field that should be named. */
const invalid: { type: ItemType; props: Record<string, Json>; field: string }[] = [
  { type: 'person', props: { name: 'R', emails: ['not-an-email'] }, field: 'emails' },
  { type: 'note', props: { body: 'notes keep text in a body doc, not props' }, field: '(props)' },
  { type: 'task', props: { status: 'finished' }, field: 'status' },
  {
    type: 'event',
    props: { start: '2026-12-15T11:00:00Z', end: '2026-12-15T10:00:00Z' },
    field: 'end',
  },
  { type: 'file', props: { mime: 'pdf', size: -1, hash: 'x', blob_ref: '' }, field: 'mime' },
  { type: 'message', props: { channel: 'pigeon', sent_at: 'yesterday' }, field: 'channel' },
]

/** Everything a user can see: live items and live links, without timestamps. */
function visibleState(graph: Graph) {
  const items = graph.storage.all(
    'SELECT id, type, title, props, body_ref, search_text FROM items WHERE deleted = 0 ORDER BY id',
  )
  const links = graph.storage.all(
    'SELECT id, from_id, to_id, name FROM links WHERE deleted = 0 ORDER BY id',
  )
  return { items, links }
}

describe('items: create, read, update and soft-delete all six types', () => {
  it.each(examples)('$type', async ({ type, title, props }) => {
    const graph = await openMemoryGraph()
    const created = graph.createItem({ type, title, props })
    expect(created).toMatchObject({ type, title, deleted: false, origin: 'user' })
    expect(created.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(created.props).toMatchObject(props)
    expect(graph.getItem(created.id)).toEqual(created)
    expect(graph.listItems({ type }).map((i) => i.id)).toEqual([created.id])

    const updated = graph.updateItem(created.id, { title: `${title} (edited)` })
    expect(updated.title).toBe(`${title} (edited)`)
    expect(updated.updatedAt > created.updatedAt).toBe(true)
    expect(updated.createdAt).toBe(created.createdAt)

    graph.deleteItem(created.id)
    expect(graph.getItem(created.id)?.deleted).toBe(true)
    expect(graph.listItems({ type })).toEqual([])
    graph.close()
  })

  it.each(invalid)(
    'rejects invalid $type props and names the field',
    async ({ type, props, field }) => {
      const graph = await openMemoryGraph()
      let error: unknown
      try {
        graph.createItem({ type, title: 'Bad', props: props as never })
      } catch (e) {
        error = e
      }
      expect(error).toBeInstanceOf(GraphError)
      expect((error as GraphError).code).toBe('invalid_props')
      expect((error as GraphError).message).toContain(field)
      expect(graph.listItems()).toEqual([])
      expect(graph.operations()).toEqual([])
      graph.close()
    },
  )

  it('fills schema defaults and rejects unknown types and empty titles', async () => {
    const graph = await openMemoryGraph()
    const task = graph.createItem({ type: 'task', title: '  Plan launch  ' })
    expect(task.title).toBe('Plan launch')
    expect(task.props).toEqual({ status: 'todo', priority: 'normal' })
    expect(() => graph.createItem({ type: 'project' as ItemType, title: 'X' })).toThrow(
      'Unknown item type',
    )
    expect(() => graph.createItem({ type: 'note', title: '   ' })).toThrow('Title must be')
    graph.close()
  })

  it('updates props field by field and validates the merged result', async () => {
    const graph = await openMemoryGraph()
    const task = graph.createItem({ type: 'task', title: 'Ship', props: { due: '2026-12-19' } })
    const done = graph.updateItem(task.id, {
      props: { status: 'done', done_at: '2026-12-16T10:00:00Z', due: undefined },
    })
    expect(done.props).toEqual({
      status: 'done',
      priority: 'normal',
      done_at: '2026-12-16T10:00:00Z',
    })
    expect(() => graph.updateItem(task.id, { props: { priority: 'urgent' } })).toThrow(GraphError)
    expect(graph.getItem(task.id)?.props.priority).toBe('normal')
    // Event end before start is caught even when only one side changes.
    const event = graph.createItem({
      type: 'event',
      title: 'Call',
      props: examples[3]?.props as never,
    })
    expect(() =>
      graph.updateItem(event.id, { props: { end: '2026-12-15T09:00:00+05:30' } }),
    ).toThrow('end')
    graph.close()
  })

  it('refuses to change a deleted item, and reports missing ones', async () => {
    const graph = await openMemoryGraph()
    const note = graph.createItem({ type: 'note', title: 'Gone' })
    graph.deleteItem(note.id)
    expect(() => graph.updateItem(note.id, { title: 'Back?' })).toThrow('is deleted')
    expect(() => graph.deleteItem(note.id)).toThrow('is deleted')
    expect(() => graph.updateItem('missing', { title: 'x' })).toThrow('No item')
    expect(graph.getItem('missing')).toBeUndefined()
    graph.close()
  })

  it('keeps the outside id so a re-import can find the item again', async () => {
    const graph = await openMemoryGraph()
    const msg = graph.createItem({
      ...(examples[5] as { type: 'message'; title: string; props: never }),
      origin: 'conn:gmail',
      sourceKey: 'gmail-123',
    })
    expect(graph.findBySource('conn:gmail', 'gmail-123')?.id).toBe(msg.id)
    expect(graph.findBySource('conn:gmail', 'other')).toBeUndefined()
    expect(() =>
      graph.createItem({
        type: 'note',
        title: 'dup',
        origin: 'conn:gmail',
        sourceKey: 'gmail-123',
      }),
    ).toThrow()
    graph.close()
  })

  it('stores a body reference for notes and files', async () => {
    const graph = await openMemoryGraph()
    const note = graph.createItem({ type: 'note', title: 'With body', bodyRef: 'ydoc:1' })
    expect(note.bodyRef).toBe('ydoc:1')
    expect(graph.updateItem(note.id, { bodyRef: null }).bodyRef).toBeNull()
    graph.close()
  })
})

describe('links: named, both ends list them, inverse labels', () => {
  async function meeting() {
    const graph = await openMemoryGraph()
    const rahul = graph.createItem({ type: 'person', title: 'Rahul', props: { name: 'Rahul' } })
    const note = graph.createItem({ type: 'note', title: 'Call notes' })
    const task = graph.createItem({ type: 'task', title: 'Send pricing' })
    return { graph, rahul, note, task }
  }

  it('shows a link on both items with the label for each side', async () => {
    const { graph, rahul, note } = await meeting()
    const link = graph.addLink(note.id, 'mentions', rahul.id)
    expect(link).toMatchObject({
      fromId: note.id,
      toId: rahul.id,
      name: 'mentions',
      deleted: false,
    })
    expect(graph.linksOf(note.id)).toEqual([
      {
        link,
        direction: 'out',
        label: 'mentions',
        other: { id: rahul.id, type: 'person', title: 'Rahul' },
      },
    ])
    expect(graph.linksOf(rahul.id)).toEqual([
      {
        link,
        direction: 'in',
        label: 'mentioned in',
        other: { id: note.id, type: 'note', title: 'Call notes' },
      },
    ])
    graph.close()
  })

  it('labels every registered link name correctly from both sides', async () => {
    const { graph, rahul, note, task } = await meeting()
    graph.addLink(task.id, 'created_from', note.id)
    graph.addLink(task.id, 'assigned_to', rahul.id)
    graph.addLink(note.id, 'about', rahul.id)
    expect(graph.linksOf(task.id).map((v) => v.label)).toEqual(['created from', 'assigned to'])
    expect(graph.linksOf(note.id).map((v) => v.label)).toEqual(['created', 'about'])
    expect(graph.linksOf(rahul.id).map((v) => v.label)).toEqual(['assigned', 'related'])
    expect(graph.linksOf(rahul.id, 'about').map((v) => v.other.id)).toEqual([note.id])
    graph.close()
  })

  it('removes a link from both ends at once', async () => {
    const { graph, rahul, note } = await meeting()
    const link = graph.addLink(note.id, 'mentions', rahul.id)
    graph.removeLink(link.id)
    expect(graph.linksOf(note.id)).toEqual([])
    expect(graph.linksOf(rahul.id)).toEqual([])
    expect(graph.getLink(link.id)?.deleted).toBe(true)
    expect(() => graph.removeLink(link.id)).toThrow('already removed')
    // The same link can be made again after removal.
    expect(graph.addLink(note.id, 'mentions', rahul.id).id).not.toBe(link.id)
    graph.close()
  })

  it('rejects links the design does not allow', async () => {
    const { graph, rahul, note, task } = await meeting()
    const fails = (fn: () => unknown, code: GraphError['code']) => {
      try {
        fn()
      } catch (e) {
        expect((e as GraphError).code).toBe(code)
        return
      }
      throw new Error('expected a GraphError')
    }
    fails(() => graph.addLink(rahul.id, 'mentions', note.id), 'invalid_link') // person cannot mention
    fails(() => graph.addLink(note.id, 'nonsense' as never, rahul.id), 'invalid_link')
    fails(() => graph.addLink(note.id, 'converted_from', note.id), 'invalid_link')
    fails(() => graph.addLink(note.id, 'mentions', 'missing'), 'not_found')
    graph.addLink(note.id, 'mentions', rahul.id)
    fails(() => graph.addLink(note.id, 'mentions', rahul.id), 'duplicate_link')
    graph.deleteItem(task.id)
    fails(() => graph.addLink(task.id, 'assigned_to', rahul.id), 'deleted')
    fails(() => graph.removeLink('missing'), 'not_found')
    graph.close()
  })

  it('hides links to a deleted item, and shows them again when it comes back', async () => {
    const { graph, rahul, note } = await meeting()
    graph.addLink(note.id, 'mentions', rahul.id)
    const { batchId } = graph.batch('user', () => graph.deleteItem(note.id))
    expect(graph.linksOf(rahul.id)).toEqual([])
    graph.undo(batchId)
    expect(graph.linksOf(rahul.id).map((v) => v.other.id)).toEqual([note.id])
    graph.close()
  })
})

describe('operations: every write is exactly one operation, in the same transaction', () => {
  it('logs one operation per write with who did it', async () => {
    const graph = await openMemoryGraph()
    const rahul = graph.createItem({ type: 'person', title: 'Rahul', props: { name: 'Rahul' } })
    const note = graph.batch('app:notes', () =>
      graph.createItem({ type: 'note', title: 'Notes' }),
    ).result
    const link = graph.addLink(note.id, 'mentions', rahul.id)
    graph.updateItem(note.id, { title: 'Call notes' })
    graph.updateItem(note.id, { title: 'Call notes' }) // no change, no operation
    graph.removeLink(link.id)
    graph.deleteItem(note.id)

    const ops = graph.operations()
    expect(ops.map((o) => [o.kind, o.target, o.field, o.actor])).toEqual([
      ['item.create', rahul.id, null, 'user'],
      ['item.create', note.id, null, 'app:notes'],
      ['link.add', link.id, null, 'user'],
      ['item.set', note.id, 'title', 'user'],
      ['link.remove', link.id, 'deleted', 'user'],
      ['item.delete', note.id, 'deleted', 'user'],
    ])
    expect(ops[3]).toMatchObject({ before: 'Notes', after: 'Call notes' })
    expect(note.origin).toBe('app:notes')
    // Each single write is its own batch; the clock only moves forward.
    expect(new Set(ops.map((o) => o.batchId)).size).toBe(6)
    const hlcs = ops.map((o) => o.hlc)
    expect([...hlcs].sort()).toEqual(hlcs)
    expect(new Set(hlcs).size).toBe(hlcs.length)
    expect(graph.operations({ target: note.id })).toHaveLength(3)
    // Item timestamps are the HLC of the operation that wrote them.
    expect(graph.getItem(note.id)?.updatedAt).toBe(ops[5]?.hlc)
    graph.close()
  })

  it('writes one item.set per changed field', async () => {
    const graph = await openMemoryGraph()
    const task = graph.createItem({ type: 'task', title: 'Ship' })
    const { batchId } = graph.batch('app:tasks', () =>
      graph.updateItem(task.id, {
        title: 'Ship v1',
        props: { status: 'doing', priority: 'normal' },
      }),
    )
    expect(graph.operations({ batchId }).map((o) => [o.field, o.before, o.after])).toEqual([
      ['title', 'Ship', 'Ship v1'],
      ['props.status', 'todo', 'doing'],
    ])
    graph.close()
  })

  it('a crash mid-write leaves neither the change nor the operation', async () => {
    // Crash on each kind of statement a write makes, before or after the operation row.
    for (const crashOn of [
      'INSERT INTO items',
      'INSERT INTO operations',
      'UPDATE items',
      'INSERT INTO links',
      'UPDATE links',
    ]) {
      const storage = await openMemoryStorage()
      const healthy = Graph.open(storage)
      const rahul = healthy.createItem({ type: 'person', title: 'Rahul', props: { name: 'Rahul' } })
      const note = healthy.createItem({ type: 'note', title: 'Notes' })
      const link = healthy.addLink(note.id, 'about', rahul.id)

      const crashing = Graph.open(failingOn(storage, (sql) => sql.trim().startsWith(crashOn)))
      const attempts = [
        () => crashing.createItem({ type: 'note', title: 'Never saved' }),
        () => crashing.updateItem(note.id, { title: 'Never renamed' }),
        () => crashing.addLink(note.id, 'mentions', rahul.id),
        () => crashing.removeLink(link.id),
        () => crashing.deleteItem(note.id),
      ]
      let crashes = 0
      for (const attempt of attempts) {
        const before = visibleState(healthy)
        const opsBefore = healthy.operations().length
        try {
          attempt()
        } catch (e) {
          expect(String(e)).toContain('Simulated crash')
          crashes++
          expect(visibleState(healthy), crashOn).toEqual(before)
          expect(healthy.operations().length, crashOn).toBe(opsBefore)
        }
      }
      expect(crashes, crashOn).toBeGreaterThan(0)
      storage.close()
    }
  })

  it('a failure anywhere in a batch rolls back the whole batch', async () => {
    const graph = await openMemoryGraph()
    const rahul = graph.createItem({ type: 'person', title: 'Rahul', props: { name: 'Rahul' } })
    const before = visibleState(graph)
    expect(() =>
      graph.batch('rule:todo', () => {
        const task = graph.createItem({ type: 'task', title: 'Send pricing' })
        graph.addLink(task.id, 'assigned_to', rahul.id)
        graph.updateItem(task.id, { props: { status: 'nope' } })
      }),
    ).toThrow(GraphError)
    expect(visibleState(graph)).toEqual(before)
    expect(graph.operations()).toHaveLength(1)
    graph.close()
  })

  it('nested batches join the outer batch', async () => {
    const graph = await openMemoryGraph()
    const { batchId } = graph.batch('user', () => {
      graph.createItem({ type: 'note', title: 'A' })
      const inner = graph.batch('ignored', () => graph.createItem({ type: 'note', title: 'B' }))
      expect(inner.batchId).toBe(graph.operations()[0]?.batchId)
    })
    const ops = graph.operations({ batchId })
    expect(ops).toHaveLength(2)
    expect(ops.every((o) => o.actor === 'user')).toBe(true)
    graph.close()
  })
})

describe('undo restores the exact previous state', () => {
  it('undoes a 10-step batch touching items, props, links and deletes', async () => {
    const graph = await openMemoryGraph()
    const rahul = graph.createItem({ type: 'person', title: 'Rahul', props: { name: 'Rahul' } })
    const note = graph.createItem({ type: 'note', title: 'Call notes' })
    const event = graph.createItem({
      type: 'event',
      title: 'Acme call',
      props: examples[3]?.props as never,
    })
    const oldLink = graph.addLink(note.id, 'notes_for', event.id)
    const old = graph.createItem({ type: 'task', title: 'Old task', props: { priority: 'low' } })
    const before = visibleState(graph)

    const { batchId } = graph.batch('assistant', () => {
      const task = graph.createItem({ type: 'task', title: 'Send pricing' }) // 1
      graph.addLink(task.id, 'created_from', note.id) // 2
      graph.addLink(task.id, 'assigned_to', rahul.id) // 3
      graph.addLink(task.id, 'scheduled_in', event.id) // 4
      graph.updateItem(task.id, { props: { due: '2026-12-19' } }) // 5
      graph.updateItem(note.id, { title: 'Acme call notes' }) // 6
      graph.updateItem(rahul.id, { props: { org: 'Acme' } }) // 7
      graph.removeLink(oldLink.id) // 8
      graph.deleteItem(old.id) // 9
      graph.updateItem(event.id, { props: { location: 'Office' } }) // 10
    })
    expect(graph.operations({ batchId })).toHaveLength(10)
    expect(visibleState(graph)).not.toEqual(before)

    const undoBatch = graph.undo(batchId)
    expect(visibleState(graph)).toEqual(before)
    expect(graph.operations({ batchId: undoBatch })).toHaveLength(10)
    expect(graph.search('pricing')).toEqual([])
    expect(graph.search('old task').map((h) => h.item.id)).toEqual([old.id])

    // Undoing the undo is redo.
    graph.undo(undoBatch)
    expect(graph.getItem(old.id)?.deleted).toBe(true)
    expect(graph.getItem(note.id)?.title).toBe('Acme call notes')
    graph.close()
  })

  it('undoes nothing and changes nothing if a step is no longer valid', async () => {
    const graph = await openMemoryGraph()
    const event = graph.createItem({
      type: 'event',
      title: 'Call',
      props: examples[3]?.props as never,
    })
    const { batchId } = graph.batch('user', () =>
      graph.updateItem(event.id, { props: { end: '2026-12-15T12:00:00+05:30' } }),
    )
    // Later the start moves past the old end, so restoring the old end would be invalid.
    graph.updateItem(event.id, { props: { start: '2026-12-15T11:00:00+05:30' } })
    const state = visibleState(graph)
    expect(() => graph.undo(batchId)).toThrow('end')
    expect(visibleState(graph)).toEqual(state)
    expect(() => graph.undo('no-such-batch')).toThrow('No batch')
    graph.close()
  })
})

describe('search', () => {
  it('finds items by title and props, every word must match, prefixes allowed', async () => {
    const graph = await openMemoryGraph()
    const items: Item[] = examples.map((e) => graph.createItem(e as never))
    const [rahul, , task, event, , message] = items as [Item, Item, Item, Item, Item, Item]
    expect(graph.search('Rahul pricing').map((h) => h.item.id)).toEqual([task.id])
    expect(
      graph
        .search('pric')
        .map((h) => h.item.id)
        .sort(),
    ).toEqual([task.id, event.id, items[4]?.id, message.id].sort())
    expect(graph.search('acme.test').map((h) => h.item.id)).toEqual([rahul.id]) // email in props
    expect(graph.search('zoom').map((h) => h.item.id)).toEqual([event.id]) // location in props
    expect(graph.search('deck', { types: ['message'] }).map((h) => h.item.id)).toEqual([message.id])
    expect(graph.search('pricing', { limit: 1 })).toHaveLength(1)
    expect(graph.search('   ')).toEqual([])
    // FTS5 syntax typed by a user is treated as words, not as a query.
    expect(graph.search('pricing" OR "x')).toEqual([])
    expect(graph.search('NEAR(pricing')).toEqual([])
    graph.close()
  })

  it('ranks title matches above matches in other text', async () => {
    const graph = await openMemoryGraph()
    const inSnippet = graph.createItem({
      type: 'message',
      title: 'Re: next week',
      props: { channel: 'email', sent_at: '2026-12-14T09:00:00Z', snippet: 'launch' },
    })
    const inTitle = graph.createItem({ type: 'task', title: 'Launch' })
    expect(graph.search('launch').map((h) => h.item.id)).toEqual([inTitle.id, inSnippet.id])
    graph.close()
  })

  it('keeps search in step with renames, prop changes and deletes', async () => {
    const graph = await openMemoryGraph()
    const person = graph.createItem({ type: 'person', title: 'Priya', props: { name: 'Priya' } })
    graph.updateItem(person.id, { title: 'Priya S', props: { org: 'Phi Labs' } })
    expect(graph.search('labs').map((h) => h.item.title)).toEqual(['Priya S'])
    graph.updateItem(person.id, { props: { org: undefined } })
    expect(graph.search('labs')).toEqual([])
    graph.deleteItem(person.id)
    expect(graph.search('priya')).toEqual([])
    expect(graph.storage.all("SELECT * FROM items_fts WHERE items_fts MATCH 'priya'")).toEqual([])
    graph.close()
  })
})

describe('schema and device', () => {
  it('migrates once and is safe to open again', async () => {
    const storage = await openMemoryStorage()
    const a = Graph.open(storage)
    a.createItem({ type: 'note', title: 'Kept' })
    expect(migrate(storage)).toBe(migrations.length)
    const b = Graph.open(storage)
    expect(b.deviceId).toBe(a.deviceId)
    expect(b.listItems().map((i) => i.title)).toEqual(['Kept'])
    expect(storage.all('PRAGMA user_version')).toEqual([{ user_version: migrations.length }])
    storage.close()
  })

  it('upgrades a Day 4 database in place, keeping its data (Day 5 requests, Day 6 permissions)', async () => {
    const storage = await openMemoryStorage()
    storage.exec(migrations[0] as string)
    storage.exec('PRAGMA user_version = 1')
    storage.run("INSERT INTO meta (key, value) VALUES ('device_id', 'day-4-device')")
    const graph = Graph.open(storage)
    expect(graph.deviceId).toBe('day-4-device')
    expect(storage.all('PRAGMA user_version')).toEqual([{ user_version: 3 }])
    expect(storage.all('SELECT count(*) AS n FROM requests')).toEqual([{ n: 0 }])
    expect(storage.all('SELECT count(*) AS n FROM principals')).toEqual([{ n: 0 }])
    storage.close()
  })

  it('never issues an older timestamp after reopening, even if the clock went back', async () => {
    const storage = await openMemoryStorage()
    const a = Graph.open(storage, { now: () => 2_000_000_000_000 })
    a.createItem({ type: 'note', title: 'Future' })
    const b = Graph.open(storage, { now: () => 1_000 })
    b.createItem({ type: 'note', title: 'Later' })
    const [first, second] = b.operations()
    expect((second?.hlc as string) > (first?.hlc as string)).toBe(true)
    storage.close()
  })

  it('uses the configured default actor', async () => {
    const graph = await openMemoryGraph({ actor: 'app:tasks' })
    graph.createItem({ type: 'task', title: 'X' })
    expect(graph.operations()[0]?.actor).toBe('app:tasks')
    expect(graph.listItems()[0]?.origin).toBe('app:tasks')
    graph.close()
  })

  it('reports persistence through the graph', async () => {
    const graph = await openMemoryGraph()
    expect((await graph.persistence()).location).toBe('memory')
    graph.close()
  })
})

describe('openGraph', () => {
  it('opens a ready-to-use graph with the right storage for this host', async () => {
    const { openGraph } = await import('../src/index.ts')
    const graph = await openGraph({ memory: true, actor: 'app:test' })
    expect(graph.storage.location).toBe('memory')
    expect(graph.createItem({ type: 'note', title: 'Hello' }).origin).toBe('app:test')
    graph.close()
  })
})
