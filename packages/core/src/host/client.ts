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
import type { PhiExport } from '../graph/export.ts'
import type { Item, ItemPatch, Link, LinkView, NewItem, SearchHit } from '../graph/graph.ts'
import type { ItemType, LinkName } from '../graph/types.ts'
import type { DeviceIdentityInfo } from '../identity/device.ts'
import type { EventPage } from '../permissions/access.ts'
import type { AppManifestInput, Grants } from '../permissions/manifest.ts'
import type { Grant, PrincipalView } from '../permissions/permissions.ts'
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
  /** Set once the Core has heard from this client, so it sends this actor events. */
  private registering: Promise<void> | undefined
  readonly actor: string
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
    if (this.seen === undefined) this.seen = answer.lastSeq
    else if (answer.lastSeq > this.seen) void this.catchUp()
    return answer
  }

  /**
   * Makes sure the Core sends this client's actor events (Day 6: events go
   * only to actors the Core has heard from, each filtered by its grants).
   * Anything committed before the Core heard us is fetched by `hello`'s catch-up.
   */
  private register(): void {
    this.registering ??= this.hello().then(
      () => undefined,
      () => {
        this.registering = undefined // no Core yet; the next leader message tries again
      },
    )
  }

  /** Receives matching events, in order, in batches. Returns a function that unsubscribes. */
  subscribe(filter: EventFilter, handler: (events: PhiEvent[]) => void): () => void {
    const subscriber = { filter, handler }
    this.subscribers.add(subscriber)
    this.register()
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
  addLink(fromId: string, name: LinkName, toId: string): Promise<Link> {
    return this.call('addLink', fromId, name, toId) as Promise<Link>
  }
  async removeLink(linkId: string): Promise<void> {
    await this.call('removeLink', linkId)
  }
  undo(batchId: string): Promise<string> {
    return this.call('undo', batchId) as Promise<string>
  }

  // Day 6: permissions and identity.
  /** What this client's actor may do right now (`all` for the person). */
  myGrants(): Promise<Grants | 'all'> {
    return this.call('myGrants') as Promise<Grants | 'all'>
  }
  /** Every app and rule with its grants: the permissions panel's data. The person only. */
  permissions(): Promise<PrincipalView[]> {
    return this.call('permissions') as Promise<PrincipalView[]>
  }
  /** Installs or updates an app. `approve` is the person saying yes at once. The person only. */
  installApp(manifest: AppManifestInput, options?: { approve?: boolean }): Promise<PrincipalView> {
    return this.call('installApp', manifest, options ?? {}) as Promise<PrincipalView>
  }
  approveApp(id: string): Promise<PrincipalView> {
    return this.call('approveApp', id) as Promise<PrincipalView>
  }
  /** Takes away one grant, or all of them. Takes effect on the app's next call. The person only. */
  revokeGrant(id: string, grant?: Grant): Promise<PrincipalView> {
    return this.call('revokeGrant', id, grant) as Promise<PrincipalView>
  }
  async uninstallApp(id: string): Promise<void> {
    await this.call('uninstallApp', id)
  }
  /** This device's public identity. The person only. */
  identity(): Promise<DeviceIdentityInfo> {
    return this.call('identity') as Promise<DeviceIdentityInfo>
  }
  /** The whole graph as one JSON document (docs/EXPORT.md). The person only. */
  exportGraph(): Promise<PhiExport> {
    return this.call('exportGraph') as Promise<PhiExport>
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
        // Events filtered for another actor are not ours (no audience: already addressed to us).
        if (message.audience !== undefined && message.audience !== this.actor) return
        if (this.catchingUp) {
          // Hold live events until the catch-up has delivered everything before them.
          void this.catchingUp.then(() => this.deliver(message.events, message.throughSeq))
        } else {
          this.deliver(message.events, message.throughSeq)
        }
        return
      case 'leader':
        // A new Core: resend everything still waiting, and fetch events we may have missed.
        for (const pending of this.pending.values()) this.transport.post(pending.message)
        if (this.subscribers.size > 0) {
          // The new Core has not heard of us yet; say hello so it sends us events.
          this.registering = undefined
          this.register()
        } else if (this.seen !== undefined && message.lastSeq > this.seen) {
          void this.catchUp()
        }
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
          const page = (await this.call('eventsSince', this.seen ?? 0, 1000)) as EventPage
          this.deliver(page.events, page.throughSeq)
          if (!page.more) break
        }
      } catch {
        // No Core answered; the next leader message tries again.
      } finally {
        this.catchingUp = undefined
      }
    })()
    return this.catchingUp
  }

  private deliver(events: PhiEvent[], throughSeq?: number): void {
    const fresh = events.filter((event) => this.seen === undefined || event.seq > this.seen)
    const newest = Math.max(fresh.at(-1)?.seq ?? 0, throughSeq ?? 0)
    if (this.seen === undefined || newest > this.seen) this.seen = newest
    if (fresh.length === 0) return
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
