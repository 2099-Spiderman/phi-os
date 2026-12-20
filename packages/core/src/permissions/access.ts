/**
 * Graph access for one actor (Day 6): the graph's read and write calls, each
 * checked against that actor's grants first. The Core host serves every
 * request through this, and every rule runs through it, so there is exactly
 * one place where permissions are enforced (Day 2 design: "every check runs in
 * one place: the Core's read and write path").
 *
 * The rules, for an actor other than the person:
 *   - Reading an item needs a read grant for its type. Lists and searches with
 *     no type only return readable types. A link shows only when the item at
 *     its other end is readable too, so a title never leaks through a link.
 *   - Creating an item needs a write grant for its type. Changing or deleting
 *     one needs read and write, because the answer is the item itself.
 *   - Adding or removing a link needs a grant for that link name and read on
 *     both ends.
 *   - Undo works only on a batch the actor made itself, and only while it
 *     still holds the grants that batch used.
 *   - Events are filtered with the same read rules.
 *   - An app's new items always carry the app as their origin, so it cannot
 *     pass off items as another app's or a connector's.
 */
import type { PhiEvent } from '../events/events.ts'
import { eventsFromOperations } from '../events/events.ts'
import {
  type Graph,
  GraphError,
  type Item,
  type ItemPatch,
  type Link,
  type LinkView,
  type NewItem,
  type SearchHit,
} from '../graph/graph.ts'
import { type ItemType, isItemType, isLinkName, type LinkName } from '../graph/types.ts'
import type { Grants } from './manifest.ts'
import type { Permissions } from './permissions.ts'

/** One page of events for an actor, and how far through the log the Core looked. */
export interface EventPage {
  events: PhiEvent[]
  /** Every operation up to here has been checked; events after it come next. */
  throughSeq: number
  /** True when the log has more operations after `throughSeq`. */
  more: boolean
}

export class GraphAccess {
  constructor(
    readonly graph: Graph,
    readonly permissions: Permissions,
    readonly actor: string,
  ) {}

  get trusted(): boolean {
    return this.permissions.isTrusted(this.actor)
  }

  /** What this actor may do right now. */
  grants(): Grants | 'all' {
    return this.permissions.grantsOf(this.actor)
  }

  // ---------------------------------------------------------------- reads

  getItem(id: string): Item | undefined {
    const item = this.graph.getItem(id)
    if (item) this.mustRead(item.type)
    return item
  }

  findBySource(origin: string, sourceKey: string): Item | undefined {
    const item = this.graph.findBySource(origin, sourceKey)
    if (item) this.mustRead(item.type)
    return item
  }

  listItems(options: { type?: ItemType; limit?: number } = {}): Item[] {
    const types = this.readableTypes(options.type ? [options.type] : undefined)
    return this.graph.listItems({
      ...(types !== undefined && { types }),
      ...(options.limit !== undefined && { limit: options.limit }),
    })
  }

  search(text: string, options: { types?: ItemType[]; limit?: number } = {}): SearchHit[] {
    const types = this.readableTypes(options.types)
    if (types !== undefined && types.length === 0) return []
    return this.graph.search(text, {
      ...(types !== undefined && { types }),
      ...(options.limit !== undefined && { limit: options.limit }),
    })
  }

  linksOf(id: string, name?: LinkName): LinkView[] {
    const item = this.graph.getItem(id)
    if (!item) throw new GraphError('not_found', `No item ${id}`)
    this.mustRead(item.type)
    const links = this.graph.linksOf(id, name)
    const grants = this.grants()
    if (grants === 'all') return links
    return links.filter((view) => grants.read.includes(view.other.type))
  }

  /** Events after `seq` this actor may see, reading at most `limit` operations. */
  eventsSince(seq: number, limit = 1000): EventPage {
    const ops = this.graph.operationsSince(seq, limit)
    const throughSeq = ops.at(-1)?.seq ?? Math.max(seq, 0)
    return {
      events: this.visible(eventsFromOperations(ops)),
      throughSeq,
      more: ops.length === limit,
    }
  }

  /** The events of a list this actor may see (read grants on every item type involved). */
  visible(events: readonly PhiEvent[]): PhiEvent[] {
    const grants = this.grants()
    if (grants === 'all') return [...events]
    return events.filter((event) => canSee(grants, event))
  }

  // ---------------------------------------------------------------- writes

  createItem(input: NewItem): Item {
    if (!isItemType(String(input?.type))) {
      throw new GraphError('invalid_type', `Unknown item type: ${String(input?.type)}`)
    }
    this.mustWrite(input.type)
    if (this.trusted) return this.write(() => this.graph.createItem(input))
    if (input.origin !== undefined && input.origin !== this.actor) {
      throw new GraphError('permission_denied', `${this.actor} may only create items as itself`)
    }
    return this.write(() => this.graph.createItem({ ...input, origin: this.actor }))
  }

  updateItem(id: string, patch: ItemPatch): Item {
    this.mustChange(id)
    return this.write(() => this.graph.updateItem(id, patch))
  }

  deleteItem(id: string): void {
    this.mustChange(id)
    this.write(() => this.graph.deleteItem(id))
  }

  addLink(fromId: string, name: LinkName, toId: string): Link {
    if (!isLinkName(String(name))) {
      throw new GraphError('invalid_link', `Unknown link name: ${String(name)}`)
    }
    this.mustLink(name)
    for (const id of [fromId, toId]) {
      const item = this.graph.getItem(id)
      if (item) this.mustRead(item.type)
    }
    return this.write(() => this.graph.addLink(fromId, name, toId))
  }

  removeLink(linkId: string): void {
    const link = this.graph.getLink(linkId)
    if (link) {
      this.mustLink(link.name)
      for (const id of [link.fromId, link.toId]) {
        const item = this.graph.getItem(id)
        if (item) this.mustRead(item.type)
      }
    }
    this.write(() => this.graph.removeLink(linkId))
  }

  undo(batchId: string): string {
    if (!this.trusted) {
      const ops = this.graph.operations({ batchId })
      for (const op of ops) {
        if (op.actor !== this.actor) {
          throw new GraphError('permission_denied', `${this.actor} may only undo its own changes`)
        }
        if (op.kind.startsWith('link.')) {
          const link = this.graph.getLink(op.target)
          if (link) this.mustLink(link.name)
        } else {
          const item = this.graph.getItem(op.target)
          if (item) this.mustWrite(item.type)
        }
      }
    }
    return this.graph.undo(batchId, this.actor)
  }

  /**
   * Runs a write as this actor, so the log names who made it. Inside a batch
   * that is already open (the host's, a rule's), it joins that batch.
   */
  private write<T>(fn: () => T): T {
    return this.graph.batch(this.actor, fn).result
  }

  // ---------------------------------------------------------------- checks

  private mustRead(type: ItemType): void {
    if (!this.permissions.canRead(this.actor, type)) {
      throw new GraphError('permission_denied', `${this.actor} may not read ${type} items`)
    }
  }

  private mustWrite(type: ItemType): void {
    if (!this.permissions.canWrite(this.actor, type)) {
      throw new GraphError('permission_denied', `${this.actor} may not write ${type} items`)
    }
  }

  private mustLink(name: LinkName): void {
    if (!this.permissions.canLink(this.actor, name)) {
      throw new GraphError('permission_denied', `${this.actor} may not add or remove ${name} links`)
    }
  }

  private mustChange(id: string): void {
    const item = this.graph.getItem(id)
    if (!item) return // the graph reports not_found
    this.mustRead(item.type)
    this.mustWrite(item.type)
  }

  /**
   * The types a list or search may cover: the asked-for types, each checked,
   * or every readable type when none were asked for. `undefined` means all.
   */
  private readableTypes(asked: readonly ItemType[] | undefined): ItemType[] | undefined {
    if (asked && asked.length > 0) {
      for (const type of asked) {
        if (!isItemType(String(type))) {
          throw new GraphError('invalid_type', `Unknown item type: ${String(type)}`)
        }
        this.mustRead(type)
      }
      return [...asked]
    }
    const grants = this.grants()
    return grants === 'all' ? undefined : grants.read
  }
}

/** True when grants cover every item type an event names. */
export function canSee(grants: Grants | 'all', event: PhiEvent): boolean {
  if (grants === 'all') return true
  const types = event.link ? [event.link.fromType, event.link.toType] : [event.itemType]
  return types.every((type) => grants.read.includes(type))
}
