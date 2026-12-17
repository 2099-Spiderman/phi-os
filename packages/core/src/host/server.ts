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
import { eventsFromOperations } from '../events/events.ts'
import { type Graph, GraphError } from '../graph/graph.ts'
import { first } from '../storage/port.ts'
import {
  type HelloAnswer,
  isMessage,
  type Method,
  methods,
  PROTOCOL_VERSION,
  type RequestMessage,
  type ResponseMessage,
  writeMethods,
} from './protocol.ts'
import type { Transport } from './transport.ts'

/** Stored answers kept for resends. A resend comes within seconds, so this is plenty. */
const KEEP_ANSWERS = 10_000

export interface CoreHostOptions extends EventBusOptions {
  /** This leader's id, sent in `hello` and `leader` messages. Default: a random UUID. */
  leaderId?: string
}

export class CoreHost {
  readonly bus: EventBus
  readonly leaderId: string
  private readonly stopListening: () => void
  private readonly stopEvents: () => void
  private writes = 0

  constructor(
    readonly graph: Graph,
    private readonly transport: Transport,
    options: CoreHostOptions = {},
  ) {
    const { leaderId, ...busOptions } = options
    this.leaderId = leaderId ?? crypto.randomUUID()
    this.bus = new EventBus(graph, busOptions)
    // Day 6: per-client permission filtering moves here, before broadcast.
    this.stopEvents = this.bus.subscribe({}, (events) =>
      transport.post({ phi: PROTOCOL_VERSION, kind: 'events', events }),
    )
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
    if (!writeMethods.has(request.method)) return reply(this.read(request.method, request.args))

    const storage = this.graph.storage
    const { result } = this.graph.batch(String(request.actor || 'user'), () => {
      const stored = first(storage, 'SELECT response FROM requests WHERE request_id = ?', [
        request.id,
      ])
      if (stored) return JSON.parse(String(stored.response)) as { value: unknown }
      const answer = { value: this.write(request.method, request.args) ?? null }
      storage.run('INSERT INTO requests (request_id, response) VALUES (?, ?)', [
        request.id,
        JSON.stringify(answer),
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

  private read(method: Method, args: unknown[]): unknown {
    const g = this.graph
    const a = args as [never, never, never]
    switch (method) {
      case 'hello':
        return {
          protocol: PROTOCOL_VERSION,
          leaderId: this.leaderId,
          lastSeq: g.lastSeq(),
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
        return eventsFromOperations(g.operationsSince(Number(a[0] ?? 0), Number(a[1] ?? 1000)))
      default:
        throw new GraphError('invalid_type', `Unknown method ${method}`)
    }
  }

  private write(method: Method, args: unknown[]): unknown {
    const g = this.graph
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
