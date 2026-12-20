/**
 * Export (Day 7 review): the whole graph as one JSON document in an open,
 * documented format (docs/EXPORT.md). The Day 2 design promised this "from
 * Week 1" as the safeguard against a browser clearing site data, until sync
 * to a second device arrives on Day 24.
 *
 * Deleted items and removed links are included with `deleted: true`, so an
 * export loses nothing that undo could still bring back. File contents (blobs)
 * join the export when the Files app stores them (Week 2).
 */
import { first } from '../storage/port.ts'
import type { Graph, Item, Link } from './graph.ts'

export const EXPORT_FORMAT = 'phi-export'
export const EXPORT_VERSION = 1

export interface PhiExport {
  format: typeof EXPORT_FORMAT
  version: typeof EXPORT_VERSION
  /** ISO time the export was made. */
  exportedAt: string
  /** The device that made it (Day 4 device id). */
  deviceId: string
  /** The database schema version (`PRAGMA user_version`) the data came from. */
  schemaVersion: number
  /** Position of the newest operation at the time of export. */
  lastSeq: number
  items: Item[]
  links: Link[]
}

export function exportGraph(graph: Graph, now: () => number = Date.now): PhiExport {
  // One read transaction, so items and links come from the same moment.
  return graph.storage.transaction(() => {
    const items = graph.storage
      .all('SELECT id FROM items ORDER BY id')
      .map((row) => graph.getItem(String(row.id)) as Item)
    const links = graph.storage
      .all('SELECT id FROM links ORDER BY id')
      .map((row) => graph.getLink(String(row.id)) as Link)
    return {
      format: EXPORT_FORMAT,
      version: EXPORT_VERSION,
      exportedAt: new Date(now()).toISOString(),
      deviceId: graph.deviceId,
      schemaVersion: Number(first(graph.storage, 'PRAGMA user_version')?.user_version ?? 0),
      lastSeq: graph.lastSeq(),
      items,
      links,
    }
  })
}
