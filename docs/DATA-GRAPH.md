# Phi data graph (Day 4, 16 Dec 2026)

The data graph is the one store every Phi app shares. Day 4 builds it in `packages/core`.
It follows the Day 2 architecture; differences are listed at the end.

## Pieces

| File | What it does |
|---|---|
| `src/storage/port.ts` | The storage port: `exec`, `run`, `all`, `transaction`, `close`. The only thing that changes between hosts. |
| `src/storage/node-sqlite.ts` | Adapter for Node (and later non-browser devices): built-in `node:sqlite`, in memory or a file. |
| `src/storage/sqlite-wasm.ts` | Adapter for browsers: sqlite-wasm in memory, or on OPFS with `opfs-sahpool` inside a Worker. |
| `src/storage/index.ts` | `openStorage()` picks the adapter for the host; `persistenceStatus()` reports whether data will survive. |
| `src/graph/schema.ts` | Tables `items`, `links`, `operations`, `meta` and the FTS5 index `items_fts`. Additive migrations only. |
| `src/graph/types.ts` | Zod schemas for the six item types and the ten link names with their inverse labels. |
| `src/graph/graph.ts` | The `Graph` class: every read and write. |
| `src/hlc.ts`, `src/ids.ts` | Hybrid logical clock timestamps and UUIDv7 ids, both created on the device. |

## Using it

```ts
import { openGraph } from '@phi/core'

const graph = await openGraph()   // file in Node, OPFS in a Worker, memory on a page
const rahul = graph.createItem({ type: 'person', title: 'Rahul', props: { name: 'Rahul', org: 'Acme' } })
const { batchId } = graph.batch('rule:todo', () => {
  const task = graph.createItem({ type: 'task', title: 'Send pricing', props: { due: '2026-12-19' } })
  graph.addLink(task.id, 'assigned_to', rahul.id)
})
graph.linksOf(rahul.id)       // [{ label: 'assigned', other: { title: 'Send pricing' }, ... }]
graph.search('rahul pricing') // ranked hits
graph.undo(batchId)           // both writes undone together
```

## Rules the code enforces

1. **Every write is exactly one operation**, written in the same SQLite transaction as the change. An update that changes three fields writes three `item.set` operations, one per field (field-level, as sync needs).
2. **A failed write leaves nothing.** Invalid props, a broken link rule or a crash part-way through roll back the whole batch.
3. **Nothing is hard-deleted.** Items and links are soft-deleted; deleted items drop out of lists, links and search.
4. **Undo writes new operations** (the inverse of the batch, newest first). So undo is logged, will sync, and undoing an undo is redo. If a step is no longer valid (for example a later edit makes the old value break the schema), the whole undo is refused and nothing changes.
5. **Timestamps never go backwards.** Item `created_at`/`updated_at` are the HLC of the operation that wrote them; after a restart the clock resumes from the newest operation.
6. **User search text is never FTS5 syntax.** Every word is quoted, all words must match, and the end of each word may be missing (`pric` finds `pricing`). Title matches weigh 10x.

## Differences from the Day 2 document

- Search covers titles and selected props (person name, org, emails; event location; message snippet; file type; note text). Day 5 added the optional `text` prop on notes, the plain-text mirror the TODO rule reads; when the Notes app stores rich text as Yjs (Week 2), `text` stays as its mirror.
- The device id is a random UUID in the `meta` table. Day 6 kept it (it is inside every logged timestamp) and added the device's Ed25519 key beside it; see PERMISSIONS.md.
- `undo` of `item.delete` is logged as `item.set deleted=false`, and undo of `link.remove` as `link.add` on the same link id, so the five operation kinds from Day 2 are unchanged.
