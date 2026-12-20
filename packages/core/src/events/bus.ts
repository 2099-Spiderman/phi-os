/**
 * The event bus (Day 5): tells every subscriber about committed changes.
 *
 * Delivery rules from the Day 2 design:
 *   - After commit, never before. The bus reads events from the operation log
 *     only after the graph reports a commit, so a rolled-back write emits nothing.
 *   - In order. Events come from the log in seq order, which is commit order,
 *     so events about one item always arrive in the order they happened.
 *   - Coalesced. A burst of writes (an import of 500 messages) is delivered as
 *     one call per subscriber per flush (about one animation frame, 16 ms),
 *     and nothing is dropped.
 *
 * The bus serves code inside the Core. Since Day 6, what leaves the Core is
 * filtered per actor by its grants: the host does it before sending events to
 * tabs and apps (server.ts), the rule runner before handing them to a rule.
 */
import type { Graph } from '../graph/graph.ts'
import { type EventFilter, eventsFromOperations, matches, type PhiEvent } from './events.ts'

export type EventHandler = (events: PhiEvent[]) => void

export interface EventBusOptions {
  /** How long to gather events before delivering them. Default 16 ms (one frame). */
  flushDelayMs?: number
  /** Called when a subscriber's handler throws. Other subscribers still get their events. */
  onError?: (error: unknown, events: PhiEvent[]) => void
}

interface Subscription {
  filter: EventFilter
  handler: EventHandler
}

/** Events read from the log in one go. Bigger bursts are split across reads, never dropped. */
const PAGE = 1000

export class EventBus {
  private cursor: number
  private timer: ReturnType<typeof setTimeout> | undefined
  private readonly subscriptions = new Set<Subscription>()
  private readonly stopListening: () => void
  private closed = false
  private readonly flushDelayMs: number
  private readonly onError: (error: unknown, events: PhiEvent[]) => void

  /** Subscribers hear about changes committed after the bus is created. */
  constructor(
    private readonly graph: Graph,
    options: EventBusOptions = {},
  ) {
    this.flushDelayMs = options.flushDelayMs ?? 16
    this.onError =
      options.onError ?? ((error) => console.error('[phi] event subscriber failed', error))
    this.cursor = graph.lastSeq()
    this.stopListening = graph.onCommit(() => this.schedule())
  }

  /** The seq of the last event delivered (or skipped as already seen). */
  get lastSeq(): number {
    return this.cursor
  }

  /** Receives matching events, in order, in batches. Returns a function that unsubscribes. */
  subscribe(filter: EventFilter, handler: EventHandler): () => void {
    const subscription = { filter, handler }
    this.subscriptions.add(subscription)
    return () => {
      this.subscriptions.delete(subscription)
    }
  }

  private schedule(): void {
    if (this.closed || this.timer !== undefined) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.flush()
    }, this.flushDelayMs)
  }

  /** Delivers everything committed so far, now. The timer calls this; tests may too. */
  flush(): void {
    if (this.closed) return
    if (this.graph.closed) {
      // The graph closed with a flush still scheduled; nothing more can be read.
      this.closed = true
      this.subscriptions.clear()
      return
    }
    // Inside an open batch the connection can read rows that may still roll
    // back, so wait for the commit (the graph will call schedule() then).
    if (this.graph.inBatch) return
    const events: PhiEvent[] = []
    for (;;) {
      const ops = this.graph.operationsSince(this.cursor, PAGE)
      if (ops.length === 0) break
      events.push(...eventsFromOperations(ops))
      this.cursor = ops.at(-1)?.seq ?? this.cursor
      if (ops.length < PAGE) break
    }
    if (events.length > 0) this.deliver(events)
  }

  private deliver(events: PhiEvent[]): void {
    for (const subscription of [...this.subscriptions]) {
      const mine = events.filter((event) => matches(subscription.filter, event))
      if (mine.length === 0) continue
      try {
        subscription.handler(mine)
      } catch (error) {
        this.onError(error, mine)
      }
    }
  }

  /** Stops delivering. Events committed but not yet delivered are delivered first. */
  close(): void {
    if (this.closed) return
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.timer = undefined
    this.flush()
    this.closed = true
    this.stopListening()
    this.subscriptions.clear()
  }
}
