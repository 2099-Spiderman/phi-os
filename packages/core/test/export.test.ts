/**
 * Day 7 review: the Day 2 design promised "export of the whole graph as JSON
 * ... in an open, documented format, from Week 1". This pins that down.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { exportGraph } from '../src/graph/export.ts'
import { CoreClient } from '../src/host/client.ts'
import { CoreHost } from '../src/host/server.ts'
import { broadcastTransport } from '../src/host/transport.ts'
import { openMemoryGraph } from './support/storage.ts'

const cleanup: (() => void)[] = []
afterEach(() => {
  for (const fn of cleanup.splice(0).reverse()) fn()
})

describe('export', () => {
  it('holds every item and link, deleted ones included, as plain JSON', async () => {
    const graph = await openMemoryGraph()
    cleanup.push(() => graph.close())
    const rahul = graph.createItem({ type: 'person', title: 'Rahul', props: { name: 'Rahul' } })
    const note = graph.createItem({ type: 'note', title: 'Call', props: { text: 'TODO: x' } })
    const link = graph.addLink(note.id, 'mentions', rahul.id)
    const gone = graph.createItem({ type: 'task', title: 'Gone' })
    graph.deleteItem(gone.id)
    graph.removeLink(link.id)

    const data = exportGraph(graph, () => Date.UTC(2026, 11, 20))
    expect(data).toMatchObject({
      format: 'phi-export',
      version: 1,
      exportedAt: '2026-12-20T00:00:00.000Z',
      deviceId: graph.deviceId,
      schemaVersion: 3,
      lastSeq: graph.lastSeq(),
    })
    expect(data.items.map((i) => [i.title, i.deleted])).toEqual([
      ['Rahul', false],
      ['Call', false],
      ['Gone', true],
    ])
    expect(data.items[1]?.props).toEqual({ text: 'TODO: x' })
    expect(data.links).toEqual([expect.objectContaining({ id: link.id, deleted: true })])
    // Survives a round trip through JSON unchanged: nothing in it is not plain data.
    expect(JSON.parse(JSON.stringify(data))).toEqual(data)
  })

  it('is served to the person only', async () => {
    const graph = await openMemoryGraph()
    const name = `phi-export-${Math.random()}`
    const ht = broadcastTransport(name)
    const ct = broadcastTransport(name)
    const host = new CoreHost(graph, ht)
    const person = new CoreClient(ct, { retryMs: 50 })
    const app = new CoreClient(ct, { retryMs: 50, actor: 'app:tasks' })
    cleanup.push(() => {
      person.close()
      app.close()
      host.close()
      ht.close()
      ct.close()
      graph.close()
    })
    graph.createItem({ type: 'task', title: 'One' })
    expect((await person.exportGraph()).items.map((i) => i.title)).toEqual(['One'])
    await expect(app.exportGraph()).rejects.toMatchObject({ code: 'permission_denied' })
  })
})
