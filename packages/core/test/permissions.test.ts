/**
 * Day 6: permissions. The Day 2 acceptance checks this file pins down:
 *
 *   - "An app without a read grant for a type gets an error on read and
 *     receives no events for that type"
 *   - "Revoking a grant takes effect on the next call"
 *   - "The permissions panel data (grants per app) is available from the Core"
 *
 * The frame check ("a message from an unregistered frame is rejected") is in
 * bridge.test.ts and, in real browsers across two origins, e2e/apps.e2e.test.ts.
 */
import { afterEach, describe, expect, it } from 'vitest'
import type { PhiEvent } from '../src/events/events.ts'
import { RuleRunner } from '../src/events/rules.ts'
import { TODO_RULE_ID, todoRule } from '../src/events/todo-rule.ts'
import { Graph, GraphError } from '../src/graph/graph.ts'
import { migrations } from '../src/graph/schema.ts'
import { CoreClient, type CoreError } from '../src/host/client.ts'
import { CoreHost } from '../src/host/server.ts'
import { broadcastTransport, type Transport } from '../src/host/transport.ts'
import { GraphAccess } from '../src/permissions/access.ts'
import { type AppManifestInput, parseManifest } from '../src/permissions/manifest.ts'
import { Permissions } from '../src/permissions/permissions.ts'
import { openMemoryGraph, openMemoryStorage } from './support/storage.ts'

const cleanup: (() => void)[] = []
afterEach(() => {
  for (const fn of cleanup.splice(0).reverse()) fn()
})

async function setup() {
  const graph = await openMemoryGraph()
  cleanup.push(() => graph.close())
  const permissions = new Permissions(graph.storage, { now: () => Date.UTC(2026, 11, 20) })
  const as = (actor: string) => new GraphAccess(graph, permissions, actor)
  return { graph, permissions, as }
}

const tasksApp: AppManifestInput = {
  id: 'app:tasks',
  name: 'Tasks',
  version: '1.0.0',
  permissions: { read: ['task', 'person'], write: ['task'], links: ['assigned_to'] },
}

/** Expects a call to fail with this GraphError or CoreError code. */
async function refused(fn: () => unknown, code = 'permission_denied') {
  let error: unknown
  try {
    await fn()
  } catch (e) {
    error = e
  }
  expect(error, 'expected the call to be refused').toBeDefined()
  expect((error as GraphError | CoreError).code).toBe(code)
}

describe('manifests', () => {
  it('accepts a good manifest and puts its grants in normal form', () => {
    const manifest = parseManifest({
      id: 'app:quick-capture',
      name: '  Quick capture ',
      version: '0.1.0',
      permissions: { read: ['task', 'note', 'task'], write: ['task'] },
    })
    expect(manifest).toEqual({
      id: 'app:quick-capture',
      name: 'Quick capture',
      version: '0.1.0',
      permissions: { read: ['note', 'task'], write: ['task'], links: [] },
    })
    expect(parseManifest({ id: 'app:x', name: 'X', version: '1.0.0' }).permissions).toEqual({
      read: [],
      write: [],
      links: [],
    })
  })

  it.each([
    ['a bad id', { ...tasksApp, id: 'tasks' }],
    ['an id with capitals', { ...tasksApp, id: 'app:Tasks' }],
    ['a missing name', { ...tasksApp, name: ' ' }],
    ['a bad version', { ...tasksApp, version: 'latest' }],
    ['an unknown item type', { ...tasksApp, permissions: { read: ['project'] } }],
    ['an unknown link name', { ...tasksApp, permissions: { links: ['likes'] } }],
    ['a typo in a key', { ...tasksApp, permision: {} }],
    ['a typo in a grant key', { ...tasksApp, permissions: { reads: ['task'] } }],
  ])('rejects %s', (_, manifest) => {
    expect(() => parseManifest(manifest)).toThrow(
      expect.objectContaining({ code: 'invalid_manifest' }),
    )
  })
})

describe('installing, approving and revoking', () => {
  it('gives a new app nothing until the person approves it', async () => {
    const { permissions, as, graph } = await setup()
    graph.createItem({ type: 'task', title: 'Send pricing' })
    const installed = permissions.installApp(tasksApp)
    expect(installed).toMatchObject({
      id: 'app:tasks',
      kind: 'app',
      name: 'Tasks',
      awaitingApproval: true,
      granted: { read: [], write: [], links: [] },
      missing: { read: ['person', 'task'], write: ['task'], links: ['assigned_to'] },
    })
    await refused(() => as('app:tasks').listItems({ type: 'task' }))

    const approved = permissions.approve('app:tasks')
    expect(approved.awaitingApproval).toBe(false)
    expect(approved.granted).toEqual({
      read: ['person', 'task'],
      write: ['task'],
      links: ['assigned_to'],
    })
    expect(approved.missing).toEqual({ read: [], write: [], links: [] })
    expect(
      as('app:tasks')
        .listItems({ type: 'task' })
        .map((t) => t.title),
    ).toEqual(['Send pricing'])
  })

  it('drops grants a new manifest no longer asks for at once, and waits for approval of new ones', async () => {
    const { permissions } = await setup()
    permissions.installApp(tasksApp, { approve: true })

    // Asks for less: the dropped grant goes now, nothing waits for approval.
    const smaller = permissions.installApp({
      ...tasksApp,
      version: '1.1.0',
      permissions: { read: ['task'], write: ['task'] },
    })
    expect(smaller.awaitingApproval).toBe(false)
    expect(smaller.granted).toEqual({ read: ['task'], write: ['task'], links: [] })
    expect(permissions.canRead('app:tasks', 'person')).toBe(false)

    // Asks for more: what it had stays, the new grant waits.
    const bigger = permissions.installApp({
      ...tasksApp,
      version: '1.2.0',
      permissions: { read: ['task', 'event'], write: ['task'] },
    })
    expect(bigger.awaitingApproval).toBe(true)
    expect(bigger.granted).toEqual({ read: ['task'], write: ['task'], links: [] })
    expect(bigger.missing).toEqual({ read: ['event'], write: [], links: [] })
    expect(bigger.manifest?.version).toBe('1.2.0')
    expect(permissions.approve('app:tasks').granted.read).toEqual(['event', 'task'])
  })

  it('revokes one grant or all of them, and uninstalls', async () => {
    const { permissions } = await setup()
    permissions.installApp(tasksApp, { approve: true })
    const one = permissions.revoke('app:tasks', { access: 'write', target: 'task' })
    expect(one.granted.write).toEqual([])
    expect(one.missing.write).toEqual(['task'])
    expect(permissions.canRead('app:tasks', 'task')).toBe(true)

    const all = permissions.revoke('app:tasks')
    expect(all.granted).toEqual({ read: [], write: [], links: [] })
    expect(all.awaitingApproval).toBe(false) // the person said no; the panel shows what is missing

    permissions.uninstall('app:tasks')
    expect(permissions.view('app:tasks')).toBeUndefined()
    expect(permissions.list()).toEqual([])
    expect(() => permissions.approve('app:tasks')).toThrow(
      expect.objectContaining({ code: 'not_found' }),
    )
    expect(() => permissions.revoke('app:nope')).toThrow(
      expect.objectContaining({ code: 'not_found' }),
    )
  })

  it('lists every app and rule for the permissions panel', async () => {
    const { permissions, graph } = await setup()
    permissions.installApp(tasksApp, { approve: true })
    permissions.installApp({
      id: 'app:notes',
      name: 'Notes',
      version: '1.0.0',
      permissions: { read: ['note'] },
    })
    new RuleRunner(graph, [todoRule]).start()
    const panel = permissions.list()
    expect(panel.map((p) => [p.id, p.kind, p.awaitingApproval])).toEqual([
      ['app:notes', 'app', true],
      ['app:tasks', 'app', false],
      [`rule:${TODO_RULE_ID}`, 'rule', false],
    ])
    expect(panel[2]).toMatchObject({
      name: 'TODO lines in notes become tasks',
      granted: {
        read: ['note', 'person', 'task'],
        write: ['task'],
        links: ['assigned_to', 'created_from'],
      },
      manifest: null,
    })
    expect(panel[1]?.installedAt).toBe('2026-12-20T00:00:00.000Z')
  })

  it('never lets an app take a rule id, and keeps a revoked rule grant until the rule changes', async () => {
    const { permissions } = await setup()
    permissions.registerRule('todo', 'TODO', { read: ['note'], write: ['task'] })
    permissions.revoke('rule:todo', { access: 'write', target: 'task' })
    permissions.registerRule('todo', 'TODO', { read: ['note'], write: ['task'] })
    expect(permissions.canWrite('rule:todo', 'task')).toBe(false) // a restart keeps the person's no
    permissions.registerRule('todo', 'TODO v2', { read: ['note', 'person'], write: ['task'] })
    expect(permissions.canWrite('rule:todo', 'task')).toBe(true) // new declared grants: re-granted
    expect(() => permissions.uninstall('rule:todo')).toThrow(
      expect.objectContaining({ code: 'invalid_manifest' }),
    )
  })

  it('keeps grants across a restart', async () => {
    const storage = await openMemoryStorage()
    const first = Graph.open(storage)
    new Permissions(storage).installApp(tasksApp, { approve: true })
    const again = new Permissions(Graph.open(storage).storage)
    expect(again.canWrite('app:tasks', 'task')).toBe(true)
    first.close()
  })
})

describe('checked graph access', () => {
  async function world() {
    const ctx = await setup()
    const { graph, permissions } = ctx
    permissions.installApp(tasksApp, { approve: true })
    const rahul = graph.createItem({ type: 'person', title: 'Rahul', props: { name: 'Rahul' } })
    const note = graph.createItem({ type: 'note', title: 'Secret pricing notes' })
    const task = graph.createItem({ type: 'task', title: 'Send pricing' })
    graph.addLink(task.id, 'created_from', note.id)
    graph.addLink(note.id, 'mentions', rahul.id)
    return { ...ctx, rahul, note, task }
  }

  it('refuses every read of a type without a read grant', async () => {
    const { as, note, task } = await world()
    const app = as('app:tasks')
    await refused(() => app.getItem(note.id))
    await refused(() => app.listItems({ type: 'note' }))
    await refused(() => app.search('pricing', { types: ['note'] }))
    await refused(() => app.linksOf(note.id))
    expect(app.getItem(task.id)?.title).toBe('Send pricing')
    expect(app.getItem('missing')).toBeUndefined()
  })

  it('shows only readable types when no type is named, and hides links to unreadable items', async () => {
    const { as, task, rahul } = await world()
    const app = as('app:tasks')
    expect(
      app
        .listItems()
        .map((i) => i.type)
        .sort(),
    ).toEqual(['person', 'task'])
    expect(app.search('pricing').map((h) => h.item.id)).toEqual([task.id]) // not the note
    expect(app.linksOf(task.id)).toEqual([]) // its only link goes to the note
    expect(app.linksOf(rahul.id)).toEqual([]) // "mentioned in" the note: hidden too
    expect(as('app:nobody').listItems()).toEqual([])
    expect(as('app:nobody').search('pricing')).toEqual([])
  })

  it('needs a write grant to create, and read plus write to change or delete', async () => {
    const { as, graph, permissions, rahul, task } = await world()
    const app = as('app:tasks')
    await refused(() => app.createItem({ type: 'note', title: 'Nope' }))
    await refused(() => app.updateItem(rahul.id, { title: 'Renamed' })) // reads people, cannot write them
    await refused(() => app.deleteItem(rahul.id))
    await refused(() => app.createItem({ type: 'project' as never, title: 'X' }), 'invalid_type')
    const made = app.createItem({ type: 'task', title: 'Call Rahul' })
    expect(made.origin).toBe('app:tasks')
    expect(app.updateItem(task.id, { props: { status: 'doing' } }).props.status).toBe('doing')
    app.deleteItem(made.id)
    await refused(() => app.updateItem('missing', { title: 'x' }), 'not_found')

    // A write-only app may create but not change what it cannot read.
    permissions.installApp(
      { id: 'app:inbox', name: 'Inbox', version: '1.0.0', permissions: { write: ['task'] } },
      { approve: true },
    )
    expect(as('app:inbox').createItem({ type: 'task', title: 'Captured' }).title).toBe('Captured')
    await refused(() => as('app:inbox').updateItem(task.id, { title: 'x' }))
    expect(graph.getItem(task.id)?.title).toBe('Send pricing')
  })

  it('stamps an app as the origin of its items and refuses a borrowed origin', async () => {
    const { as } = await world()
    const app = as('app:tasks')
    await refused(() => app.createItem({ type: 'task', title: 'Fake mail', origin: 'conn:gmail' }))
    expect(
      app.createItem({ type: 'task', title: 'Mine', origin: 'app:tasks', sourceKey: 'k1' }).origin,
    ).toBe('app:tasks')
    expect(
      as('user').createItem({ type: 'task', title: 'Imported', origin: 'conn:gmail' }).origin,
    ).toBe('conn:gmail')
  })

  it('needs the link name grant and read on both ends to add or remove a link', async () => {
    const { as, graph, rahul, note, task } = await world()
    const app = as('app:tasks')
    await refused(() => app.addLink(task.id, 'about', rahul.id)) // no grant for "about"
    await refused(() => app.addLink(task.id, 'likes' as never, rahul.id), 'invalid_link')
    const link = app.addLink(task.id, 'assigned_to', rahul.id)
    expect(link.origin).toBe('app:tasks')
    app.removeLink(link.id)
    const created = graph.linksOf(task.id).find((l) => l.link.name === 'created_from')
    await refused(() => app.removeLink(created?.link.id ?? '')) // no grant, and the note is unreadable
    expect(graph.linksOf(note.id).length).toBe(2)
  })

  it('undoes only batches the app made, and only while it still holds their grants', async () => {
    const { as, graph, permissions } = await world()
    const app = as('app:tasks')
    const userBatch = graph.batch('user', () =>
      graph.createItem({ type: 'task', title: 'By the person' }),
    ).batchId
    await refused(() => app.undo(userBatch))

    const own = graph.batch('app:tasks', () =>
      app.createItem({ type: 'task', title: 'By the app' }),
    )
    const ownLink = graph.batch('app:tasks', () =>
      app.addLink(own.result.id, 'assigned_to', graph.listItems({ type: 'person' })[0]?.id ?? ''),
    )
    app.undo(ownLink.batchId)
    permissions.revoke('app:tasks', { access: 'write', target: 'task' })
    await refused(() => app.undo(own.batchId))
    expect(graph.getItem(own.result.id)?.deleted).toBe(false)
  })

  it('denies an actor with no principal everything, and allows the person everything', async () => {
    const { as, note } = await world()
    for (const actor of ['assistant', 'conn:gmail', 'app:unknown', 'rule:made-up']) {
      await refused(() => as(actor).getItem(note.id))
      await refused(() => as(actor).createItem({ type: 'task', title: 'x' }))
    }
    expect(as('user').getItem(note.id)?.title).toBe('Secret pricing notes')
    expect(as('user').grants()).toBe('all')
  })

  it('filters events and pages through the log for one actor', async () => {
    const { as, graph, note } = await world()
    const app = as('app:tasks')
    const all = as('user').eventsSince(0)
    expect(all.events.length).toBeGreaterThan(app.eventsSince(0).events.length)
    // No event about the note, nor about links that touch it.
    const seen = app.eventsSince(0).events
    expect(
      seen.some((e) => e.id === note.id || e.link?.toId === note.id || e.link?.fromId === note.id),
    ).toBe(false)
    expect(seen.map((e) => e.itemType).every((t) => t === 'task' || t === 'person')).toBe(true)

    // Paging reads a fixed number of operations, so a page can be empty yet not the end.
    for (let i = 0; i < 5; i++) graph.createItem({ type: 'note', title: `n${i}` })
    graph.createItem({ type: 'task', title: 'After the notes' })
    const start = graph.lastSeq() - 6
    const page1 = app.eventsSince(start, 5)
    expect(page1).toEqual({ events: [], throughSeq: start + 5, more: true })
    const page2 = app.eventsSince(page1.throughSeq, 5)
    expect(page2.events.map((e) => e.topic)).toEqual(['item.created'])
    expect(page2.more).toBe(false)
    expect(app.eventsSince(graph.lastSeq())).toEqual({
      events: [],
      throughSeq: graph.lastSeq(),
      more: false,
    })
  })
})

describe('permissions through the Core host', () => {
  let channelCount = 0
  function wire() {
    const name = `phi-perm-${Date.now()}-${channelCount++}-${Math.random()}`
    const transports: Transport[] = []
    const transport = () => {
      const t = broadcastTransport(name)
      transports.push(t)
      return t
    }
    cleanup.push(() => {
      for (const t of transports) t.close()
    })
    return transport
  }

  async function hosted() {
    const transport = wire()
    const graph = await openMemoryGraph()
    const host = new CoreHost(graph, transport(), { flushDelayMs: 1 })
    cleanup.push(() => {
      host.close()
      graph.close()
    })
    const client = (actor: string) => {
      const c = new CoreClient(transport(), { actor, retryMs: 50, timeoutMs: 5000 })
      cleanup.push(() => c.close())
      return c
    }
    return { host, graph, client, transport }
  }

  function collect(client: CoreClient): PhiEvent[] {
    const got: PhiEvent[] = []
    client.subscribe({}, (events) => got.push(...events))
    return got
  }

  async function until(check: () => boolean, ms = 2000) {
    const end = Date.now() + ms
    while (!check()) {
      if (Date.now() > end) throw new Error('timed out waiting')
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
  }

  it('gives an app without a read grant an error on read and no events for that type', async () => {
    const { client } = await hosted()
    const person = client('user')
    await person.installApp(tasksApp, { approve: true })
    const app = client('app:tasks')
    await app.hello()
    const appEvents = collect(app)
    const personEvents = collect(person)
    await person.hello()

    const note = await person.createItem({ type: 'note', title: 'Private' })
    const task = await person.createItem({ type: 'task', title: 'Shared' })
    await until(() => appEvents.some((e) => e.id === task.id))
    await until(() => personEvents.some((e) => e.id === task.id))

    await refused(() => app.getItem(note.id))
    await refused(() => app.listItems({ type: 'note' }))
    expect(appEvents.map((e) => e.id)).toEqual([task.id]) // never the note
    expect(personEvents.map((e) => e.id)).toEqual([note.id, task.id])
  })

  it('applies a revoke on the very next call and the next event delivery', async () => {
    const { client } = await hosted()
    const person = client('user')
    await person.installApp(tasksApp, { approve: true })
    const app = client('app:tasks')
    const appEvents = collect(app)
    await app.hello()
    const first = await app.createItem({ type: 'task', title: 'Before' })
    await until(() => appEvents.some((e) => e.id === first.id))
    expect((await app.getItem(first.id))?.title).toBe('Before')

    const after = await person.revokeGrant('app:tasks', { access: 'read', target: 'task' })
    expect(after.granted.read).toEqual(['person'])
    await refused(() => app.getItem(first.id)) // the very next call
    const second = await person.createItem({ type: 'task', title: 'After' })
    const marker = await person.createItem({
      type: 'person',
      title: 'Marker',
      props: { name: 'Marker' },
    })
    await until(() => appEvents.some((e) => e.id === marker.id))
    expect(appEvents.some((e) => e.id === second.id)).toBe(false)
    expect(await app.myGrants()).toEqual({
      read: ['person'],
      write: ['task'],
      links: ['assigned_to'],
    })
  })

  it('serves the permissions panel to the person only', async () => {
    const { client } = await hosted()
    const person = client('user')
    await person.installApp(tasksApp)
    expect((await person.permissions()).map((p) => [p.id, p.awaitingApproval])).toEqual([
      ['app:tasks', true],
    ])
    expect((await person.approveApp('app:tasks')).awaitingApproval).toBe(false)
    expect(await person.myGrants()).toBe('all')

    const app = client('app:tasks')
    await refused(() => app.permissions())
    await refused(() => app.installApp({ ...tasksApp, permissions: { read: ['note'] } }))
    await refused(() => app.approveApp('app:tasks'))
    await refused(() => app.revokeGrant('app:tasks'))
    await refused(() => app.uninstallApp('app:tasks'))
    await refused(() => app.identity())
    await person.uninstallApp('app:tasks')
    expect(await person.permissions()).toEqual([])
    await refused(() => person.identity(), 'not_found') // this host was started without one
  })

  it("never hands one actor another actor's stored answer", async () => {
    const { host, client, transport: channel } = await hosted()
    const person = client('user')
    await person.installApp(tasksApp, { approve: true })
    // The person writes with a known request id ...
    const secret = await person.call('createItem', { type: 'note', title: 'Secret' })
    const id = host.graph.storage.all('SELECT request_id FROM requests ORDER BY n DESC LIMIT 1')[0]
      ?.request_id as string
    expect(secret).toMatchObject({ title: 'Secret' })
    // ... and an app resends that id, hoping for the stored answer.
    const transport = channel()
    const answers: unknown[] = []
    transport.listen((m) => {
      if ((m as { to?: string }).to === 'thief') answers.push(m)
    })
    transport.post({
      phi: 2,
      kind: 'request',
      id,
      from: 'thief',
      actor: 'app:tasks',
      method: 'createItem',
      args: [{ type: 'task', title: 'x' }],
    })
    await until(() => answers.length > 0)
    expect(answers[0]).toMatchObject({ ok: false, error: { code: 'permission_denied' } })
    expect(JSON.stringify(answers[0])).not.toContain('Secret')
  })

  it('refuses a request that does not say who is asking', async () => {
    const { client } = await hosted()
    await refused(() => client('').hello())
  })

  it('catches a filtered client up after a leader change without replaying or skipping', async () => {
    const transport = wire()
    const graph = await openMemoryGraph()
    const first = new CoreHost(graph, transport(), { flushDelayMs: 1, leaderId: 'one' })
    const person = new CoreClient(transport(), { retryMs: 30 })
    const app = new CoreClient(transport(), { actor: 'app:tasks', retryMs: 30 })
    cleanup.push(() => {
      person.close()
      app.close()
      graph.close()
    })
    await person.installApp(tasksApp, { approve: true })
    const got = collect(app)
    await app.hello()
    await person.createItem({ type: 'task', title: 'One' })
    await until(() => got.length === 1)

    // The leader goes; changes land while no Core is broadcasting.
    first.close()
    graph.createItem({ type: 'note', title: 'Hidden' })
    graph.createItem({ type: 'task', title: 'Two' })
    const second = new CoreHost(graph, transport(), { flushDelayMs: 1, leaderId: 'two' })
    cleanup.push(() => second.close())
    await until(() => got.length === 2)
    await person.createItem({ type: 'task', title: 'Three' })
    await until(() => got.length === 3)
    expect(got.map((e) => e.seq)).toEqual([...got.map((e) => e.seq)].sort((a, b) => a - b))
    expect(app.lastSeq).toBe(graph.lastSeq())
  })
})

describe('rules under permissions', () => {
  it('stops a rule from writing what its grant was revoked for', async () => {
    const { graph, permissions } = await setup()
    const errors: unknown[] = []
    const runner = new RuleRunner(graph, [todoRule], { onError: (e) => errors.push(e) })
    runner.start()
    graph.createItem({ type: 'note', title: 'Call', props: { text: 'TODO: send pricing' } })
    runner.runNow()
    expect(graph.listItems({ type: 'task' }).map((t) => t.title)).toEqual(['Send pricing'])

    permissions.revoke(`rule:${TODO_RULE_ID}`, { access: 'write', target: 'task' })
    graph.createItem({ type: 'note', title: 'Call 2', props: { text: 'TODO: book room' } })
    runner.runNow()
    runner.stop()
    expect(graph.listItems({ type: 'task' })).toHaveLength(1)
    expect(errors).toHaveLength(1)
    expect((errors[0] as GraphError).code).toBe('permission_denied')
  })

  it('never shows a rule events it may not read', async () => {
    const { graph, permissions } = await setup()
    const seen: string[] = []
    const runner = new RuleRunner(graph, [
      {
        id: 'watcher',
        name: 'Watcher',
        grants: { read: ['task'] },
        filter: {},
        handle: (event) => seen.push(event.itemType),
      },
    ])
    runner.start()
    graph.createItem({ type: 'note', title: 'n' })
    graph.createItem({ type: 'task', title: 't' })
    runner.runNow()
    expect(seen).toEqual(['task'])
    permissions.revoke('rule:watcher')
    graph.createItem({ type: 'task', title: 't2' })
    runner.runNow()
    runner.stop()
    expect(seen).toEqual(['task'])
  })
})

describe('schema', () => {
  it('upgrades a Day 5 database, keeping its stored answers as the person’s', async () => {
    const storage = await openMemoryStorage()
    storage.exec(migrations[0] as string)
    storage.exec(migrations[1] as string)
    storage.exec('PRAGMA user_version = 2')
    storage.run(`INSERT INTO requests (request_id, response) VALUES ('r1', '{"value":null}')`)
    const graph = Graph.open(storage)
    expect(storage.all('SELECT request_id, actor FROM requests')).toEqual([
      { request_id: 'r1', actor: 'user' },
    ])
    graph.close()
  })

  it('rejects a grant row that is not read, write or link', async () => {
    const { graph, permissions } = await setup()
    permissions.installApp(tasksApp)
    expect(() =>
      graph.storage.run(
        "INSERT INTO grants (principal, access, target, granted_at) VALUES ('app:tasks', 'admin', 'x', 'now')",
      ),
    ).toThrow()
    expect(() => new GraphError('permission_denied', 'x')).not.toThrow()
  })
})
