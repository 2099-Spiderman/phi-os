/**
 * The Core client (Day 5): how a tab or frame talks to the Phi Core, wherever
 * the Core is running (its own tab's Worker, or another tab's).
 *
 * - Requests are resent until answered, with the same id, so a leader change
 *   mid-request loses nothing; the Core applies each write once (see server.ts).
 * - Events arrive in order and are never repeated: each carries its log seq,
 *   and the client drops any it has already seen.
 * - When a new leader appears, the client asks it for every event since the
 *   last one it saw, so nothing committed during the change is missed.
 */
import type { EventFilter, PhiEvent } from '../events/events.ts'
import { matches } from '../events/events.ts'
import type { Item, ItemPatch, LinkView, NewItem, SearchHit } from '../graph/graph.ts'
import type { ItemType, LinkName } from '../graph/types.ts'
import {
  type HelloAnswer,
  isMessage,
  type Method,
  PROTOCOL_VERSION,
  type RequestMessage,
} from './protocol.ts'
import type { Transport } from './transport.ts'

export interface CoreClientOptions {
  /** Who this client writes as, such as `user` or `app:tasks`. Default `user`. */
  actor?: string
  /** Resend an unanswered request after this long. Default 500 ms. */
  retryMs?: number
  /** Give up on a request after this long. Default 30 s (a leader change takes well under that). */
  timeoutMs?: number
}

/** Thrown when the Core refuses a request; `code` is the GraphError code. */
export class CoreError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'CoreError'
  }
}

interface Pending {
  message: RequestMessage
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  retry: ReturnType<typeof setInterval>
  deadline: ReturnType<typeof setTimeout>
}

type Subscriber = { filter: EventFilter; handler: (events: PhiEvent[]) => void }

export class CoreClient {
  readonly id = crypto.randomUUID()
  private readonly pending = new Map<string, Pending>()
  private readonly subscribers = new Set<Subscriber>()
  private readonly stopListening: () => void
  /** Newest event seq delivered to subscribers. */
  private seen: number | undefined
  private catchingUp: Promise<void> | undefined
  private readonly actor: string
  private readonly retryMs: number
  private readonly timeoutMs: number

  constructor(
    private readonly transport: Transport,
    options: CoreClientOptions = {},
  ) {
    this.actor = options.actor ?? 'user'
    this.retryMs = options.retryMs ?? 500
    this.timeoutMs = options.timeoutMs ?? 30_000
    this.stopListening = transport.listen((message) => this.receive(message))
  }

  /** The newest event seq this client has delivered, if any. */
  get lastSeq(): number | undefined {
    return this.seen
  }

  /**
   * Waits for a Core and returns its details. Events this client delivers
   * start after the log position returned here.
   */
  async hello(): Promise<HelloAnswer> {
    const answer = (await this.call('hello')) as HelloAnswer
    this.seen ??= answer.lastSeq
    return answer
  }

  /** Receives matching events, in order, in batches. Returns a function that unsubscribes. */
  subscribe(filter: EventFilter, handler: (events: PhiEvent[]) => void): () => void {
    const subscriber = { filter, handler }
    this.subscribers.add(subscriber)
    return () => {
      this.subscribers.delete(subscriber)
    }
  }

  // Typed wrappers for the graph methods the Core serves.
  getItem(id: string): Promise<Item | null> {
    return this.call('getItem', id) as Promise<Item | null>
  }
  listItems(options?: { type?: ItemType; limit?: number }): Promise<Item[]> {
    return this.call('listItems', options ?? {}) as Promise<Item[]>
  }
  search(text: string, options?: { types?: ItemType[]; limit?: number }): Promise<SearchHit[]> {
    return this.call('search', text, options ?? {}) as Promise<SearchHit[]>
  }
  linksOf(id: string, name?: LinkName): Promise<LinkView[]> {
    return this.call('linksOf', id, ...(name ? [name] : [])) as Promise<LinkView[]>
  }
  createItem(input: NewItem): Promise<Item> {
    return this.call('createItem', input) as Promise<Item>
  }
  updateItem(id: string, patch: ItemPatch): Promise<Item> {
    return this.call('updateItem', id, patch) as Promise<Item>
  }
  async deleteItem(id: string): Promise<void> {
    await this.call('deleteItem', id)
  }
  addLink(fromId: string, name: LinkName, toId: string): Promise<unknown> {
    return this.call('addLink', fromId, name, toId)
  }
  async removeLink(linkId: string): Promise<void> {
    await this.call('removeLink', linkId)
  }
  undo(batchId: string): Promise<string> {
    return this.call('undo', batchId) as Promise<string>
  }

  /** Sends one request and waits for its answer, resending until a Core answers. */
  call(method: Method, ...args: unknown[]): Promise<unknown> {
    const message: RequestMessage = {
      phi: PROTOCOL_VERSION,
      kind: 'request',
      id: crypto.randomUUID(),
      from: this.id,
      actor: this.actor,
      method,
      args: stripUndefined(args),
    }
    return new Promise((resolve, reject) => {
      const pending: Pending = {
        message,
        resolve,
        reject,
        retry: setInterval(() => this.transport.post(message), this.retryMs),
        deadline: setTimeout(() => {
          this.settle(message.id)
          reject(new CoreError('timeout', `No Phi Core answered ${method} in ${this.timeoutMs} ms`))
        }, this.timeoutMs),
      }
      this.pending.set(message.id, pending)
      this.transport.post(message)
    })
  }

  private settle(id: string): Pending | undefined {
    const pending = this.pending.get(id)
    if (!pending) return undefined
    clearInterval(pending.retry)
    clearTimeout(pending.deadline)
    this.pending.delete(id)
    return pending
  }

  private receive(message: unknown): void {
    if (!isMessage(message)) return
    switch (message.kind) {
      case 'response': {
        if (message.to !== this.id) return
        const pending = this.settle(message.id)
        if (!pending) return // a late duplicate answer to a resent request
        if (message.ok) pending.resolve(message.value)
        else
          pending.reject(
            new CoreError(
              message.error?.code ?? 'internal',
              message.error?.message ?? 'Request failed',
            ),
          )
        return
      }
      case 'events':
        if (this.catchingUp) {
          // Hold live events until the catch-up has delivered everything before them.
          void this.catchingUp.then(() => this.deliver(message.events))
        } else {
          this.deliver(message.events)
        }
        return
      case 'leader':
        // A new Core: resend everything still waiting, and fetch events we may have missed.
        for (const pending of this.pending.values()) this.transport.post(pending.message)
        if (this.seen !== undefined && message.lastSeq > this.seen) void this.catchUp()
        return
      case 'request':
        return
    }
  }

  /** Fetches and delivers every event after the last one seen. */
  private catchUp(): Promise<void> {
    this.catchingUp ??= (async () => {
      try {
        for (;;) {
          const events = (await this.call('eventsSince', this.seen ?? 0, 1000)) as PhiEvent[]
          this.deliver(events)
          if (events.length < 1000) break
        }
      } catch {
        // No Core answered; the next leader message tries again.
      } finally {
        this.catchingUp = undefined
      }
    })()
    return this.catchingUp
  }

  private deliver(events: PhiEvent[]): void {
    const fresh = events.filter((event) => this.seen === undefined || event.seq > this.seen)
    if (fresh.length === 0) return
    this.seen = fresh.at(-1)?.seq ?? this.seen
    for (const subscriber of [...this.subscribers]) {
      const mine = fresh.filter((event) => matches(subscriber.filter, event))
      if (mine.length === 0) continue
      try {
        subscriber.handler(mine)
      } catch (error) {
        console.error('[phi] event subscriber failed', error)
      }
    }
  }

  /** Stops the client. Requests still waiting are rejected. */
  close(): void {
    this.stopListening()
    for (const [id, pending] of [...this.pending]) {
      this.settle(id)
      pending.reject(new CoreError('closed', 'The Phi client was closed'))
    }
    this.subscribers.clear()
  }
}

/** Structured clone keeps `undefined`, but JSON answers and Zod defaults are simpler without it. */
function stripUndefined(args: unknown[]): unknown[] {
  while (args.length > 0 && args.at(-1) === undefined) args.pop()
  return args
}
