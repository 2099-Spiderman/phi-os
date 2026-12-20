/**
 * The Core host (Day 5): the one place, in the leader tab's Worker, that owns
 * the graph. Other tabs and frames send it requests over the transport; it
 * answers, and it broadcasts every committed change as events.
 *
 * A write's answer is stored in the same transaction as the write (the
 * `requests` table). If a leader closes after writing but before its answer
 * arrives, the client resends to the next leader, which finds the stored answer
 * and returns it instead of writing twice. That is how a leader change loses
 * nothing and duplicates nothing.
 */
import { EventBus, type EventBusOptions } from '../events/bus.ts'
import type { PhiEvent } from '../events/events.ts'
import { exportGraph } from '../graph/export.ts'
import { type Graph, GraphError } from '../graph/graph.ts'
import type { DeviceIdentityInfo } from '../identity/device.ts'
import { GraphAccess } from '../permissions/access.ts'
import { type Grant, Permissions, TRUSTED_ACTOR } from '../permissions/permissions.ts'
import { first } from '../storage/port.ts'
import {
  type HelloAnswer,
  isMessage,
  type Method,
  methods,
  PROTOCOL_VERSION,
  type RequestMessage,
  type ResponseMessage,
  trustedMethods,
  writeMethods,
} from './protocol.ts'
import type { Transport } from './transport.ts'

/** Stored answers kept for resends. A resend comes within seconds, so this is plenty. */
const KEEP_ANSWERS = 10_000

/** Distinct actors the Core sends events to. Apps are few; this only guards against floods. */
const MAX_AUDIENCES = 1000

export interface CoreHostOptions extends EventBusOptions {
  /** This leader's id, sent in `hello` and `leader` messages. Default: a random UUID. */
  leaderId?: string
  /** This device's identity (Day 6), served to the person by the `identity` method. */
  identity?: DeviceIdentityInfo
}

export class CoreHost {
  readonly bus: EventBus
  readonly leaderId: string
  /** Grants for every app and rule (Day 6). */
  readonly permissions: Permissions
  private readonly identity: DeviceIdentityInfo | undefined
  private readonly stopListening: () => void
  private readonly stopEvents: () => void
  private writes = 0
  /**
   * Actors that have asked the Core something, and so get events. Each gets
   * its own copy, filtered by its own grants at the moment of sending.
   */
  private readonly audiences = new Set<string>([TRUSTED_ACTOR])

  constructor(
    readonly graph: Graph,
    private readonly transport: Transport,
    options: CoreHostOptions = {},
  ) {
    const { leaderId, identity, ...busOptions } = options
    this.leaderId = leaderId ?? crypto.randomUUID()
    this.identity = identity
    this.permissions = new Permissions(graph.storage)
    this.bus = new EventBus(graph, busOptions)
    this.stopEvents = this.bus.subscribe({}, (events) => this.broadcast(events))
    this.stopListening = transport.listen((message) => {
      if (isMessage(message) && message.kind === 'request') this.handle(message)
    })
    // Tell waiting clients a Core is here, so they resend at once instead of waiting.
    transport.post({
      phi: PROTOCOL_VERSION,
      kind: 'leader',
      leaderId: this.leaderId,
      lastSeq: graph.lastSeq(),
    })
  }

  /**
   * Sends each actor only the events its grants cover (Day 2: "The Core drops
   * an event for any subscriber whose grants do not cover that item type").
   * Grants are read now, so a revoke stops events from the next delivery.
   */
  private broadcast(events: PhiEvent[]): void {
    const throughSeq = this.bus.lastSeq
    for (const audience of this.audiences) {
      const visible = new GraphAccess(this.graph, this.permissions, audience).visible(events)
      if (visible.length === 0) continue
      this.transport.post({
        phi: PROTOCOL_VERSION,
        kind: 'events',
        audience,
        events: visible,
        throughSeq,
      })
    }
  }

  private handle(request: RequestMessage): void {
    let response: ResponseMessage
    try {
      response = this.answer(request)
    } catch (error) {
      response = {
        phi: PROTOCOL_VERSION,
        kind: 'response',
        id: request.id,
        to: request.from,
        ok: false,
        error:
          error instanceof GraphError
            ? { code: error.code, message: error.message }
            : { code: 'internal', message: String(error) },
      }
    }
    this.transport.post(response)
  }

  private answer(request: RequestMessage): ResponseMessage {
    const reply = (value: unknown): ResponseMessage => ({
      phi: PROTOCOL_VERSION,
      kind: 'response',
      id: request.id,
      to: request.from,
      ok: true,
      value,
    })
    if (!(methods as readonly string[]).includes(request.method) || !Array.isArray(request.args)) {
      throw new GraphError('invalid_type', `Unknown method ${String(request.method)}`)
    }
    if (typeof request.actor !== 'string' || request.actor.length === 0) {
      throw new GraphError('permission_denied', 'A request must say who is asking')
    }
    const access = new GraphAccess(this.graph, this.permissions, request.actor)
    if (trustedMethods.has(request.method) && !access.trusted) {
      throw new GraphError('permission_denied', `Only the person may call ${request.method}`)
    }
    this.remember(request.actor)
    if (!writeMethods.has(request.method))
      return reply(this.read(access, request.method, request.args))

    const storage = this.graph.storage
    const { result } = this.graph.batch(request.actor, () => {
      const stored = first(storage, 'SELECT response, actor FROM requests WHERE request_id = ?', [
        request.id,
      ])
      if (stored) {
        // A stored answer goes only to the actor who asked, never to one reusing the id.
        if (stored.actor !== request.actor) {
          throw new GraphError('permission_denied', 'That request id belongs to someone else')
        }
        return JSON.parse(String(stored.response)) as { value: unknown }
      }
      const answer = { value: this.write(access, request.method, request.args) ?? null }
      storage.run('INSERT INTO requests (request_id, response, actor) VALUES (?, ?, ?)', [
        request.id,
        JSON.stringify(answer),
        request.actor,
      ])
      if (++this.writes % 1000 === 0) {
        storage.run('DELETE FROM requests WHERE n <= (SELECT max(n) FROM requests) - ?', [
          KEEP_ANSWERS,
        ])
      }
      return answer
    })
    return reply(result.value)
  }

  /** Starts sending events to an actor once it has asked the Core anything. */
  private remember(actor: string): void {
    if (this.audiences.has(actor)) return
    if (this.audiences.size >= MAX_AUDIENCES) {
      // Drop the oldest; it is re-added on its next request and catches up then.
      const oldest = [...this.audiences].find((a) => a !== TRUSTED_ACTOR)
      if (oldest) this.audiences.delete(oldest)
    }
    this.audiences.add(actor)
  }

  private read(g: GraphAccess, method: Method, args: unknown[]): unknown {
    const a = args as [never, never, never]
    switch (method) {
      case 'hello':
        return {
          protocol: PROTOCOL_VERSION,
          leaderId: this.leaderId,
          lastSeq: this.graph.lastSeq(),
        } satisfies HelloAnswer
      case 'getItem':
        return g.getItem(a[0]) ?? null
      case 'listItems':
        return g.listItems(a[0])
      case 'search':
        return g.search(a[0], a[1])
      case 'linksOf':
        return g.linksOf(a[0], a[1])
      case 'eventsSince':
        return g.eventsSince(Number(a[0] ?? 0), Math.min(Math.max(Number(a[1] ?? 1000), 1), 5000))
      case 'myGrants':
        return g.grants()
      case 'permissions':
        return this.permissions.list()
      case 'identity':
        if (!this.identity) throw new GraphError('not_found', 'This Core has no device identity')
        return this.identity
      case 'exportGraph':
        return exportGraph(this.graph)
      default:
        throw new GraphError('invalid_type', `Unknown method ${method}`)
    }
  }

  private write(g: GraphAccess, method: Method, args: unknown[]): unknown {
    const a = args as [never, never, never]
    switch (method) {
      case 'createItem':
        return g.createItem(a[0])
      case 'updateItem':
        return g.updateItem(a[0], a[1])
      case 'deleteItem':
        return g.deleteItem(a[0])
      case 'addLink':
        return g.addLink(a[0], a[1], a[2])
      case 'removeLink':
        return g.removeLink(a[0])
      case 'undo':
        return g.undo(a[0])
      case 'installApp':
        return this.permissions.installApp(a[0], (a[1] as { approve?: boolean } | undefined) ?? {})
      case 'approveApp':
        return this.permissions.approve(String(a[0]))
      case 'revokeGrant':
        return this.permissions.revoke(String(a[0]), a[1] as Grant | undefined)
      case 'uninstallApp':
        this.permissions.uninstall(String(a[0]))
        return null
      default:
        throw new GraphError('invalid_type', `Unknown method ${method}`)
    }
  }

  /** Stops serving. Changes committed but not yet broadcast are broadcast first. */
  close(): void {
    this.stopListening()
    this.bus.close()
    this.stopEvents()
  }
}
