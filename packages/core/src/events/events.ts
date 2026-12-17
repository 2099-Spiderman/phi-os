/**
 * Phi events (Day 5): what the event bus delivers.
 *
 * Every event is made from committed operations in the log, so an event can
 * only describe a change that really happened. Events carry ids, never item
 * data: a subscriber that wants the new title asks the Core, and that read is
 * where Day 6 permissions apply (Day 2 design, "Event shape").
 */
import type { OperationWithContext } from '../graph/graph.ts'
import type { ItemType, LinkName } from '../graph/types.ts'

export const topics = [
  'item.created',
  'item.updated',
  'item.deleted',
  'link.added',
  'link.removed',
] as const

export type Topic = (typeof topics)[number]

export interface PhiEvent {
  topic: Topic
  /** The item that changed, or for link events the link's `from` item. */
  itemType: ItemType
  /** Item id for item events, link id for link events. */
  id: string
  /** Both ends of the link, for link events only. */
  link?: { name: LinkName; fromId: string; toId: string; fromType: ItemType; toType: ItemType }
  /**
   * For `item.updated`: the fields that changed, like `title` or `props.due`.
   * `deleted` here means an undo brought a deleted item back.
   */
  changedFields?: string[]
  /** Who caused it: `user`, `app:tasks`, `rule:todo`, `conn:gmail`. */
  actor: string
  /** Groups the events of one user action. */
  batchId: string
  hlc: string
  /** Position in the operation log. Strictly increasing; used to resume and to skip repeats. */
  seq: number
}

export interface EventFilter {
  /** Topics to receive, or `item.*` / `link.*`. Default: all. */
  topics?: readonly (Topic | 'item.*' | 'link.*')[]
  /** Item types to receive. A link event matches if either end has one of these types. */
  itemTypes?: readonly ItemType[]
  /** Item or link ids to receive. A link event matches if either end is listed. */
  ids?: readonly string[]
}

export function matches(filter: EventFilter, event: PhiEvent): boolean {
  if (filter.topics && filter.topics.length > 0) {
    const family = event.topic.startsWith('item.') ? 'item.*' : 'link.*'
    if (!filter.topics.includes(event.topic) && !filter.topics.includes(family)) return false
  }
  if (filter.itemTypes && filter.itemTypes.length > 0) {
    const types = event.link ? [event.link.fromType, event.link.toType] : [event.itemType]
    if (!types.some((type) => filter.itemTypes?.includes(type))) return false
  }
  if (filter.ids && filter.ids.length > 0) {
    const ids = event.link ? [event.id, event.link.fromId, event.link.toId] : [event.id]
    if (!ids.some((id) => filter.ids?.includes(id))) return false
  }
  return true
}

/**
 * Turns operations (oldest first) into events. Field changes to one item in
 * one batch that sit next to each other in the log become one `item.updated`
 * event listing every changed field, as the Day 2 event shape describes.
 */
export function eventsFromOperations(ops: readonly OperationWithContext[]): PhiEvent[] {
  const events: PhiEvent[] = []
  for (const op of ops) {
    if (op.itemType === null) continue // cannot happen with the graph's foreign keys
    const base = { actor: op.actor, batchId: op.batchId, hlc: op.hlc, seq: op.seq }
    switch (op.kind) {
      case 'item.create':
        events.push({ topic: 'item.created', itemType: op.itemType, id: op.target, ...base })
        break
      case 'item.delete':
        events.push({ topic: 'item.deleted', itemType: op.itemType, id: op.target, ...base })
        break
      case 'item.set': {
        const field = op.field ?? ''
        const last = events.at(-1)
        if (
          last?.topic === 'item.updated' &&
          last.id === op.target &&
          last.batchId === op.batchId
        ) {
          if (!last.changedFields?.includes(field)) last.changedFields?.push(field)
          Object.assign(last, { hlc: op.hlc, seq: op.seq })
        } else {
          events.push({
            topic: 'item.updated',
            itemType: op.itemType,
            id: op.target,
            changedFields: [field],
            ...base,
          })
        }
        break
      }
      case 'link.add':
      case 'link.remove':
        if (op.link === null) continue
        events.push({
          topic: op.kind === 'link.add' ? 'link.added' : 'link.removed',
          itemType: op.itemType,
          id: op.target,
          link: { ...op.link },
          ...base,
        })
        break
    }
  }
  return events
}
