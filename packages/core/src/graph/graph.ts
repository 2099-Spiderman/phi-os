/**
 * The Phi data graph: items, named links between them, and the operation log.
 *
 * Every write goes through here. Each write becomes exactly one operation, and
 * the operation commits in the same SQLite transaction as the change it
 * describes, so the log and the data can never disagree (Day 2 design). The log
 * is what gives Phi undo (Day 4), events (Day 5), an audit trail, and sync on Day 24.
 *
 * Day 5: after the outermost batch commits, the graph tells its commit
 * listeners. It never tells them before commit, and a batch that rolls back
 * tells no one, so nothing can react to a change that did not happen.
 */
import { HybridClock } from '../hlc.ts'
import { uuidv7 } from '../ids.ts'
import { type PersistenceStatus, persistenceStatus } from '../storage/index.ts'
import { first, type Row, type SqlValue, type StoragePort } from '../storage/port.ts'
import { migrate } from './schema.ts'
import {
  type ItemPropsInput,
  type ItemType,
  isItemType,
  isLinkName,
  itemTypes,
  type LinkName,
  linkAllows,
  linkTypes,
  searchText,
} from './types.ts'

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json }

export interface Item {
  id: string
  type: ItemType
  title: string
  props: Record<string, Json>
  bodyRef: string | null
  /** Which app or connector created it, for example `app:notes` or `conn:gmail`. */
  origin: string
  /** The id in the outside system, so a re-import updates instead of duplicating. */
  sourceKey: string | null
  createdAt: string
  updatedAt: string
  deleted: boolean
}

export interface Link {
  id: string
  fromId: string
  toId: string
  name: LinkName
  origin: string
  createdAt: string
  updatedAt: string
  deleted: boolean
}

export type OperationKind = 'item.create' | 'item.set' | 'item.delete' | 'link.add' | 'link.remove'

export interface Operation {
  seq: number
  opId: string
  hlc: string
  /** Who caused it: `user`, `app:tasks`, `assistant`, `conn:gmail`. */
  actor: string
  kind: OperationKind
  /** The item id or link id that changed. */
  target: string
  /** For item.set: `title`, `body_ref`, `deleted` or `props.<name>`. */
  field: string | null
  before: Json
  after: Json
  /** Groups the operations of one user action; undo works on a whole batch. */
  batchId: string
}

/** An operation plus the facts about its target that events carry. */
export interface OperationWithContext extends Operation {
  /** Type of the item changed; for a link operation, the type of the link's `from` item. */
  itemType: ItemType | null
  link: {
    name: LinkName
    fromId: string
    toId: string
    fromType: ItemType
    toType: ItemType
  } | null
}

/** One link as seen from one item: the label reads correctly from that side. */
export interface LinkView {
  link: Link
  direction: 'out' | 'in'
  /** `mentions` on the note, `mentioned in` on the person. */
  label: string
  other: { id: string; type: ItemType; title: string }
}

export interface SearchHit {
  item: Item
  /** bm25 score from FTS5; lower is a better match. */
  score: number
}

export type NewItem<T extends ItemType = ItemType> = {
  type: T
  title: string
  props?: ItemPropsInput<T>
  bodyRef?: string
  origin?: string
  sourceKey?: string
}

export interface ItemPatch {
  title?: string
  /** Props to change. A key set to `undefined` removes that prop (if the type allows it). */
  props?: Record<string, Json | undefined>
  bodyRef?: string | null
}

export interface GraphOptions {
  /** Actor for writes made outside an explicit batch. Default `user`. */
  actor?: string
  /** Wall clock for the HLC. Tests pass a fake one. */
  now?: () => number
}

/** Thrown for any write the graph refuses. Nothing is written when it is thrown. */
export class GraphError extends Error {
  constructor(
    readonly code:
      | 'invalid_type'
      | 'invalid_props'
      | 'invalid_title'
      | 'not_found'
      | 'deleted'
      | 'invalid_link'
      | 'duplicate_link'
      | 'nothing_to_undo'
      | 'permission_denied'
      | 'invalid_manifest',
    message: string,
    readonly issues?: unknown,
  ) {
    super(message)
    this.name = 'GraphError'
  }
}

const ITEM_COLUMNS =
  'id, type, title, props, body_ref, origin, source_key, created_at, updated_at, deleted'

interface BatchContext {
  id: string
  actor: string
}

/** Called after a batch commits, with that batch's id and the newest operation seq. */
export type CommitListener = (commit: { batchId: string; lastSeq: number }) => void

export class Graph {
  private batchContext: BatchContext | undefined
  private readonly commitListeners = new Set<CommitListener>()

  private constructor(
    readonly storage: StoragePort,
    readonly deviceId: string,
    private readonly clock: HybridClock,
    private readonly defaultActor: string,
  ) {}

  /** Opens a graph on a storage port, creating or upgrading the schema. */
  static open(storage: StoragePort, options: GraphOptions = {}): Graph {
    migrate(storage)
    let deviceId = first(storage, "SELECT value FROM meta WHERE key = 'device_id'")?.value
    if (typeof deviceId !== 'string') {
      deviceId = crypto.randomUUID()
      storage.run("INSERT INTO meta (key, value) VALUES ('device_id', ?)", [deviceId])
    }
    const last = first(storage, 'SELECT max(hlc) AS hlc FROM operations')?.hlc
    const clock = new HybridClock(
      deviceId,
      options.now ?? Date.now,
      typeof last === 'string' ? last : undefined,
    )
    return new Graph(storage, deviceId, clock, options.actor ?? 'user')
  }

  private isClosed = false

  close(): void {
    if (this.isClosed) return
    this.isClosed = true
    this.commitListeners.clear()
    this.storage.close()
  }

  /** True once `close()` has run. Listeners such as the event bus stop then. */
  get closed(): boolean {
    return this.isClosed
  }

  /** Where the data lives and whether the browser will keep it. */
  persistence(request = false): Promise<PersistenceStatus> {
    return persistenceStatus(this.storage, request)
  }

  // ---------------------------------------------------------------- batches

  /**
   * Runs `fn` as one user action: one transaction, one batch id, undone together.
   * If `fn` throws, nothing it wrote is kept. Nested batches join the outer one.
   */
  batch<T>(actor: string, fn: () => T): { batchId: string; result: T } {
    if (this.batchContext) {
      const result = this.storage.transaction(fn)
      return { batchId: this.batchContext.id, result }
    }
    const context = { id: uuidv7(), actor }
    this.batchContext = context
    let result: T
    try {
      result = this.storage.transaction(fn)
    } finally {
      this.batchContext = undefined
    }
    this.notifyCommit(context.id)
    return { batchId: context.id, result }
  }

  /**
   * Registers a listener that runs after every committed batch (Day 5). The
   * event bus and the rule runner use it. Returns a function that removes it.
   */
  onCommit(listener: CommitListener): () => void {
    this.commitListeners.add(listener)
    return () => this.commitListeners.delete(listener)
  }

  private notifyCommit(batchId: string): void {
    if (this.commitListeners.size === 0) return
    const lastSeq = this.lastSeq()
    for (const listener of [...this.commitListeners]) {
      try {
        listener({ batchId, lastSeq })
      } catch (error) {
        // A listener must never undo or hide a commit that already happened.
        reportListenerError(error)
      }
    }
  }

  /** True while a batch's transaction is open. Nothing may be announced until it commits. */
  get inBatch(): boolean {
    return this.batchContext !== undefined
  }

  /** The seq of the newest operation, or 0 for an empty log. */
  lastSeq(): number {
    return Number(first(this.storage, 'SELECT max(seq) AS seq FROM operations')?.seq ?? 0)
  }

  /** A single write outside a batch gets its own batch and the default actor. */
  private write<T>(fn: () => T): T {
    return this.batch(this.batchContext?.actor ?? this.defaultActor, fn).result
  }

  private record(
    kind: OperationKind,
    target: string,
    field: string | null,
    before: Json,
    after: Json,
  ): string {
    const context = this.batchContext
    if (!context) throw new Error('record() must run inside a batch')
    const hlc = this.clock.now()
    this.storage.run(
      `INSERT INTO operations (op_id, hlc, actor, kind, target, field, before, after, batch_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        uuidv7(),
        hlc,
        context.actor,
        kind,
        target,
        field,
        before === null ? null : JSON.stringify(before),
        after === null ? null : JSON.stringify(after),
        context.id,
      ],
    )
    return hlc
  }

  // ---------------------------------------------------------------- items

  createItem<T extends ItemType>(input: NewItem<T>): Item {
    return this.write(() => {
      if (!isItemType(input.type)) {
        throw new GraphError('invalid_type', `Unknown item type: ${String(input.type)}`)
      }
      const title = checkTitle(input.title)
      const props = parseProps(input.type, input.props ?? {})
      const id = uuidv7()
      const origin = input.origin ?? this.batchContext?.actor ?? this.defaultActor
      const snapshot = {
        type: input.type,
        title,
        props,
        body_ref: input.bodyRef ?? null,
        origin,
        source_key: input.sourceKey ?? null,
      }
      const hlc = this.record('item.create', id, null, null, snapshot)
      this.storage.run(
        `INSERT INTO items (${ITEM_COLUMNS}, search_text) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        [
          id,
          input.type,
          title,
          JSON.stringify(props),
          snapshot.body_ref,
          origin,
          snapshot.source_key,
          hlc,
          hlc,
          searchText(input.type, props),
        ],
      )
      return this.mustGet(id)
    })
  }

  /** Returns the item, including soft-deleted ones (check `deleted`). */
  getItem(id: string): Item | undefined {
    const row = first(this.storage, `SELECT ${ITEM_COLUMNS} FROM items WHERE id = ?`, [id])
    return row ? toItem(row) : undefined
  }

  /** Finds an item by the id it has in an outside system (for connectors). */
  findBySource(origin: string, sourceKey: string): Item | undefined {
    const row = first(
      this.storage,
      `SELECT ${ITEM_COLUMNS} FROM items WHERE origin = ? AND source_key = ?`,
      [origin, sourceKey],
    )
    return row ? toItem(row) : undefined
  }

  /**
   * Live items, newest first. `type` or `types` narrows the list (Day 6 uses
   * `types` to show an app only the types it may read); an empty `types` list
   * matches nothing.
   */
  listItems(
    options: { type?: ItemType; types?: readonly ItemType[]; limit?: number } = {},
  ): Item[] {
    const limit = options.limit ?? 100
    const types = options.type ? [options.type] : options.types
    if (types && types.length === 0) return []
    const rows = types
      ? this.storage.all(
          `SELECT ${ITEM_COLUMNS} FROM items WHERE type IN (${types.map(() => '?').join(', ')})
             AND deleted = 0 ORDER BY id DESC LIMIT ?`,
          [...types, limit],
        )
      : this.storage.all(
          `SELECT ${ITEM_COLUMNS} FROM items WHERE deleted = 0 ORDER BY id DESC LIMIT ?`,
          [limit],
        )
    return rows.map(toItem)
  }

  /**
   * Changes some fields of an item. Each changed field is one `item.set`
   * operation (field-level, so two devices editing different fields both win
   * when sync arrives). Unchanged fields write nothing.
   */
  updateItem(id: string, patch: ItemPatch): Item {
    return this.write(() => {
      const item = this.mustGetLive(id)
      if (patch.title !== undefined) {
        this.setField(item, 'title', item.title, checkTitle(patch.title))
      }
      if (patch.bodyRef !== undefined) {
        this.setField(item, 'body_ref', item.bodyRef, patch.bodyRef)
      }
      if (patch.props) {
        const merged: Record<string, unknown> = { ...item.props }
        for (const [key, value] of Object.entries(patch.props)) {
          if (value === undefined) delete merged[key]
          else merged[key] = value
        }
        const props = parseProps(item.type, merged)
        const keys = new Set([...Object.keys(item.props), ...Object.keys(props)])
        for (const key of [...keys].sort()) {
          this.setField(item, `props.${key}`, item.props[key] ?? null, props[key] ?? null)
        }
      }
      return this.mustGet(id)
    })
  }

  /** Soft delete: the item disappears from lists, links and search, but can be undone. */
  deleteItem(id: string): void {
    this.write(() => {
      const item = this.mustGetLive(id)
      const hlc = this.record('item.delete', id, 'deleted', false, true)
      this.storage.run('UPDATE items SET deleted = 1, updated_at = ? WHERE id = ?', [hlc, item.id])
    })
  }

  private setField(item: Item, field: string, before: Json, after: Json): void {
    if (jsonEqual(before, after)) return
    const hlc = this.record('item.set', item.id, field, before, after)
    this.applyField(item.id, field, after, hlc)
  }

  /** Writes one field. Props changes are re-validated against the type schema. */
  private applyField(id: string, field: string, value: Json, hlc: string): void {
    if (field === 'title') {
      this.storage.run('UPDATE items SET title = ?, updated_at = ? WHERE id = ?', [
        checkTitle(value),
        hlc,
        id,
      ])
    } else if (field === 'body_ref') {
      this.storage.run('UPDATE items SET body_ref = ?, updated_at = ? WHERE id = ?', [
        value as string | null,
        hlc,
        id,
      ])
    } else if (field === 'deleted') {
      this.storage.run('UPDATE items SET deleted = ?, updated_at = ? WHERE id = ?', [
        value ? 1 : 0,
        hlc,
        id,
      ])
    } else if (field.startsWith('props.')) {
      const item = this.mustGet(id)
      const key = field.slice('props.'.length)
      const next: Record<string, unknown> = { ...item.props }
      if (value === null) delete next[key]
      else next[key] = value
      const props = parseProps(item.type, next)
      this.storage.run('UPDATE items SET props = ?, search_text = ?, updated_at = ? WHERE id = ?', [
        JSON.stringify(props),
        searchText(item.type, props),
        hlc,
        id,
      ])
    } else {
      throw new Error(`Unknown field ${field}`)
    }
  }

  private mustGet(id: string): Item {
    const item = this.getItem(id)
    if (!item) throw new GraphError('not_found', `No item ${id}`)
    return item
  }

  private mustGetLive(id: string): Item {
    const item = this.mustGet(id)
    if (item.deleted) throw new GraphError('deleted', `Item ${id} is deleted`)
    return item
  }

  // ---------------------------------------------------------------- links

  /** Adds a named, directed link. Both items list it from then on. */
  addLink(fromId: string, name: LinkName, toId: string): Link {
    return this.write(() => {
      if (!isLinkName(name)) throw new GraphError('invalid_link', `Unknown link name: ${name}`)
      const from = this.mustGetLive(fromId)
      const to = this.mustGetLive(toId)
      if (from.id === to.id) throw new GraphError('invalid_link', 'An item cannot link to itself')
      if (!linkAllows(name, from.type, to.type)) {
        throw new GraphError('invalid_link', `${name} cannot link ${from.type} to ${to.type}`)
      }
      const existing = first(
        this.storage,
        'SELECT id FROM links WHERE from_id = ? AND to_id = ? AND name = ? AND deleted = 0',
        [fromId, toId, name],
      )
      if (existing) {
        throw new GraphError('duplicate_link', `${from.title} already ${name} ${to.title}`)
      }
      const id = uuidv7()
      const origin = this.batchContext?.actor ?? this.defaultActor
      const hlc = this.record('link.add', id, null, null, {
        from_id: fromId,
        to_id: toId,
        name,
        origin,
      })
      this.storage.run(
        `INSERT INTO links (id, from_id, to_id, name, origin, created_at, updated_at, deleted)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0)`,
        [id, fromId, toId, name, origin, hlc, hlc],
      )
      return this.mustGetLink(id)
    })
  }

  removeLink(linkId: string): void {
    this.write(() => {
      const link = this.mustGetLink(linkId)
      if (link.deleted) throw new GraphError('deleted', `Link ${linkId} is already removed`)
      const hlc = this.record('link.remove', linkId, 'deleted', false, true)
      this.storage.run('UPDATE links SET deleted = 1, updated_at = ? WHERE id = ?', [hlc, linkId])
    })
  }

  getLink(id: string): Link | undefined {
    const row = first(this.storage, 'SELECT * FROM links WHERE id = ?', [id])
    return row ? toLink(row) : undefined
  }

  private mustGetLink(id: string): Link {
    const link = this.getLink(id)
    if (!link) throw new GraphError('not_found', `No link ${id}`)
    return link
  }

  /**
   * Every live link touching an item, from both directions, with the label that
   * reads correctly from this item's side. Links to deleted items are hidden.
   * Two indexed lookups (links_from, links_to), so this stays fast on big graphs.
   */
  linksOf(id: string, name?: LinkName): LinkView[] {
    const nameFilter = name ? 'AND l.name = ?' : ''
    const params: SqlValue[] = name ? [id, name, id, name] : [id, id]
    const rows = this.storage.all(
      `SELECT l.*, 'out' AS direction, o.id AS other_id, o.type AS other_type, o.title AS other_title
         FROM links l JOIN items o ON o.id = l.to_id
        WHERE l.from_id = ? ${nameFilter} AND l.deleted = 0 AND o.deleted = 0
       UNION ALL
       SELECT l.*, 'in' AS direction, o.id, o.type, o.title
         FROM links l JOIN items o ON o.id = l.from_id
        WHERE l.to_id = ? ${nameFilter} AND l.deleted = 0 AND o.deleted = 0
       ORDER BY created_at`,
      params,
    )
    return rows.map((row) => {
      const link = toLink(row)
      const direction = row.direction as 'out' | 'in'
      const spec = linkTypes[link.name]
      return {
        link,
        direction,
        label: direction === 'out' ? spec.label : spec.inverse,
        other: {
          id: String(row.other_id),
          type: row.other_type as ItemType,
          title: String(row.other_title),
        },
      }
    })
  }

  // ---------------------------------------------------------------- search

  /**
   * Full-text search over titles and searchable props, ranked by bm25 with
   * title matches weighted 10x. Every word must match; the last letters of each
   * word may be missing ("pric" finds "pricing").
   */
  search(text: string, options: { types?: ItemType[]; limit?: number } = {}): SearchHit[] {
    const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
    if (words.length === 0) return []
    // Each word is quoted, so FTS5 operators typed by the user are just text.
    const query = words.map((w) => `"${w}"*`).join(' ')
    const types = options.types ?? []
    const typeFilter = types.length > 0 ? `AND i.type IN (${types.map(() => '?').join(', ')})` : ''
    const rows = this.storage.all(
      `SELECT ${ITEM_COLUMNS.split(', ')
        .map((c) => `i.${c}`)
        .join(', ')}, bm25(items_fts, 10.0, 1.0) AS score
         FROM items_fts JOIN items i ON i.rowid = items_fts.rowid
        WHERE items_fts MATCH ? ${typeFilter}
        ORDER BY score LIMIT ?`,
      [query, ...types, options.limit ?? 20],
    )
    return rows.map((row) => ({ item: toItem(row), score: Number(row.score) }))
  }

  // ---------------------------------------------------------------- log and undo

  /**
   * Operations after `seq`, oldest first, with the item and link facts the
   * event bus needs (item type, link ends). At most `limit` rows per call.
   */
  operationsSince(seq: number, limit = 1000): OperationWithContext[] {
    const rows = this.storage.all(
      `SELECT o.*, i.type AS item_type, l.from_id AS link_from, l.to_id AS link_to,
              l.name AS link_name, fi.type AS from_type, ti.type AS to_type
         FROM operations o
         LEFT JOIN items i ON i.id = o.target
         LEFT JOIN links l ON l.id = o.target
         LEFT JOIN items fi ON fi.id = l.from_id
         LEFT JOIN items ti ON ti.id = l.to_id
        WHERE o.seq > ?
        ORDER BY o.seq
        LIMIT ?`,
      [seq, limit],
    )
    return rows.map((row) => ({
      ...toOperation(row),
      itemType: (row.item_type ?? row.from_type ?? null) as ItemType | null,
      link:
        row.link_from === null || row.link_from === undefined
          ? null
          : {
              name: row.link_name as LinkName,
              fromId: String(row.link_from),
              toId: String(row.link_to),
              fromType: row.from_type as ItemType,
              toType: row.to_type as ItemType,
            },
    }))
  }

  operations(filter: { batchId?: string; target?: string } = {}): Operation[] {
    const rows = filter.batchId
      ? this.storage.all('SELECT * FROM operations WHERE batch_id = ? ORDER BY seq', [
          filter.batchId,
        ])
      : filter.target
        ? this.storage.all('SELECT * FROM operations WHERE target = ? ORDER BY seq', [
            filter.target,
          ])
        : this.storage.all('SELECT * FROM operations ORDER BY seq')
    return rows.map(toOperation)
  }

  /**
   * Undoes a whole batch by writing its inverse operations, newest first, as a
   * new batch. The undo is itself logged (so it syncs, and undoing it is redo).
   * If any step is no longer valid, nothing is changed.
   */
  undo(batchId: string, actor = this.defaultActor): string {
    const ops = this.operations({ batchId })
    if (ops.length === 0) throw new GraphError('nothing_to_undo', `No batch ${batchId}`)
    return this.batch(actor, () => {
      for (const op of ops.reverse()) this.invert(op)
    }).batchId
  }

  private invert(op: Operation): void {
    switch (op.kind) {
      case 'item.create': {
        const hlc = this.record('item.delete', op.target, 'deleted', false, true)
        this.storage.run('UPDATE items SET deleted = 1, updated_at = ? WHERE id = ?', [
          hlc,
          op.target,
        ])
        return
      }
      case 'item.delete':
      case 'item.set': {
        const field = op.field as string
        const hlc = this.record('item.set', op.target, field, op.after, op.before)
        this.applyField(op.target, field, op.before, hlc)
        return
      }
      case 'link.add': {
        const hlc = this.record('link.remove', op.target, 'deleted', false, true)
        this.storage.run('UPDATE links SET deleted = 1, updated_at = ? WHERE id = ?', [
          hlc,
          op.target,
        ])
        return
      }
      case 'link.remove': {
        const link = this.mustGetLink(op.target)
        const hlc = this.record('link.add', op.target, 'deleted', true, false)
        this.storage.run('UPDATE links SET deleted = 0, updated_at = ? WHERE id = ?', [
          hlc,
          link.id,
        ])
        return
      }
    }
  }
}

// ---------------------------------------------------------------- helpers

function reportListenerError(error: unknown): void {
  // Logged, never thrown: the batch is already committed.
  console.error('[phi] commit listener failed', error)
}

function checkTitle(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new GraphError('invalid_title', 'Title must be a non-empty string')
  }
  return value.trim()
}

function parseProps(type: ItemType, props: unknown): Record<string, Json> {
  const result = itemTypes[type].safeParse(props)
  if (!result.success) {
    throw new GraphError(
      'invalid_props',
      `Invalid ${type}: ${result.error.issues.map((i) => `${i.path.join('.') || '(props)'} ${i.message}`).join('; ')}`,
      result.error.issues,
    )
  }
  return result.data as Record<string, Json>
}

function jsonEqual(a: Json, b: Json): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

function parseJson(value: SqlValue | undefined): Json {
  return value === null || value === undefined ? null : (JSON.parse(String(value)) as Json)
}

function toItem(row: Row): Item {
  return {
    id: String(row.id),
    type: row.type as ItemType,
    title: String(row.title),
    props: parseJson(row.props) as Record<string, Json>,
    bodyRef: row.body_ref === null ? null : String(row.body_ref),
    origin: String(row.origin),
    sourceKey: row.source_key === null ? null : String(row.source_key),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    deleted: Number(row.deleted) === 1,
  }
}

function toLink(row: Row): Link {
  return {
    id: String(row.id),
    fromId: String(row.from_id),
    toId: String(row.to_id),
    name: row.name as LinkName,
    origin: String(row.origin),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    deleted: Number(row.deleted) === 1,
  }
}

function toOperation(row: Row): Operation {
  return {
    seq: Number(row.seq),
    opId: String(row.op_id),
    hlc: String(row.hlc),
    actor: String(row.actor),
    kind: row.kind as OperationKind,
    target: String(row.target),
    field: row.field === null ? null : String(row.field),
    before: parseJson(row.before),
    after: parseJson(row.after),
    batchId: String(row.batch_id),
  }
}
