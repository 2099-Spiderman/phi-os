// Runs inside a Worker, so openGraph picks sqlite-wasm on OPFS (opfs-sahpool).
import { openGraph } from '../../src/index.ts'

self.addEventListener('message', async (event: MessageEvent<'write' | 'read'>) => {
  try {
    const graph = await openGraph({ name: 'restart-check.db' })
    if (event.data === 'write') {
      const rahul = graph.createItem({ type: 'person', title: 'Rahul', props: { name: 'Rahul' } })
      const note = graph.createItem({ type: 'note', title: 'Notes from before the restart' })
      graph.addLink(note.id, 'mentions', rahul.id)
    }
    const status = await graph.persistence(true)
    const result = {
      status,
      items: graph
        .listItems()
        .map((i) => i.title)
        .sort(),
      links: graph.linksOf(graph.search('restart')[0]?.item.id ?? '').map((l) => l.label),
      operations: graph.operations().length,
      deviceId: graph.deviceId,
    }
    graph.close()
    postMessage(result)
  } catch (error) {
    postMessage({ error: String(error) })
  }
})
