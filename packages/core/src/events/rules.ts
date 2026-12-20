/**
 * Core rules (Day 5): cross-app behaviour that no single app owns, such as
 * "a TODO line in a note becomes a linked task" (Day 2 design, "Rules and
 * automations"). Rules are the seed of Day 20's automations.
 *
 * Each rule keeps its own place in the operation log (a cursor in the `meta`
 * table). The rule's writes and the cursor move are one transaction, so after a
 * crash or reload the rule resumes exactly where it stopped: an event is never
 * skipped, and a write the rule already made is never made twice. Every write a
 * rule makes is logged with the actor `rule:<id>`, so it can be audited and
 * undone like any other change.
 */
import type { Graph } from '../graph/graph.ts'
import { GraphAccess } from '../permissions/access.ts'
import type { Grants } from '../permissions/manifest.ts'
import { Permissions } from '../permissions/permissions.ts'
import { first } from '../storage/port.ts'
import { type EventFilter, eventsFromOperations, matches, type PhiEvent } from './events.ts'

export interface Rule {
  /** Stable id, like `todo`. Writes are logged as `rule:<id>`. */
  id: string
  /** Shown in the permissions panel, like "TODO lines become tasks". */
  name: string
  /**
   * What the rule may read and write (Day 6). The rule only hears about items
   * it may read, and every call it makes is checked against these grants,
   * exactly like an app's.
   */
  grants: Partial<Grants>
  filter: EventFilter
  /**
   * Handles one event. Runs inside a batch, so everything it writes commits
   * together with the rule's cursor, or not at all. Events the rule caused
   * itself are never passed in. `graph` is checked against the rule's grants.
   */
  handle(event: PhiEvent, graph: GraphAccess): void
}

export interface RuleRunnerOptions {
  /** Called when a rule throws. The rule skips that event and carries on. */
  onError?: (error: unknown, rule: Rule, event: PhiEvent) => void
  /** Delay before running after a commit. Default 0: as soon as the current task ends. */
  delayMs?: number
}

const PAGE = 500

export class RuleRunner {
  private timer: ReturnType<typeof setTimeout> | undefined
  private stopListening: (() => void) | undefined
  private running = false
  private readonly onError: NonNullable<RuleRunnerOptions['onError']>
  private readonly permissions: Permissions

  constructor(
    private readonly graph: Graph,
    private readonly rules: readonly Rule[],
    private readonly options: RuleRunnerOptions = {},
  ) {
    this.onError =
      options.onError ??
      ((error, rule) => console.error(`[phi] rule ${rule.id} failed on an event`, error))
    this.permissions = new Permissions(graph.storage)
  }

  /**
   * Starts the rules: catches up on everything committed since each rule last
   * ran, then follows new commits. A rule seen for the first time starts at the
   * end of the log; it does not rewrite history.
   */
  start(): void {
    for (const rule of this.rules) {
      // Day 6: list the rule and its grants in the permissions panel.
      this.permissions.registerRule(rule.id, rule.name, rule.grants)
    }
    for (const rule of this.rules) {
      if (this.cursorOf(rule) === undefined) this.saveCursor(rule, this.graph.lastSeq())
    }
    this.stopListening ??= this.graph.onCommit(() => this.schedule())
    this.runNow()
  }

  stop(): void {
    this.stopListening?.()
    this.stopListening = undefined
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.timer = undefined
  }

  /** Where a rule is in the log; undefined if it has never run on this graph. */
  cursorOf(rule: Rule): number | undefined {
    const value = first(this.graph.storage, 'SELECT value FROM meta WHERE key = ?', [
      cursorKey(rule),
    ])?.value
    return value === undefined || value === null ? undefined : Number(value)
  }

  private saveCursor(rule: Rule, seq: number): void {
    this.graph.storage.run(
      'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
      [cursorKey(rule), String(seq)],
    )
  }

  private schedule(): void {
    if (this.timer !== undefined || this.stopListening === undefined) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.runNow()
    }, this.options.delayMs ?? 0)
  }

  /** Processes every pending event for every rule. Tests call it to run rules at once. */
  runNow(): void {
    if (this.graph.closed) return
    if (this.running) return // a rule's own commit re-schedules; the loop below picks it up
    if (this.graph.inBatch) {
      // Never act on changes that are not committed yet.
      this.schedule()
      return
    }
    this.running = true
    try {
      for (const rule of this.rules) this.catchUp(rule)
    } finally {
      this.running = false
    }
  }

  private catchUp(rule: Rule): void {
    const actor = `rule:${rule.id}`
    const access = new GraphAccess(this.graph, this.permissions, actor)
    let cursor = this.cursorOf(rule) ?? this.graph.lastSeq()
    for (;;) {
      const ops = this.graph.operationsSince(cursor, PAGE)
      if (ops.length === 0) return
      const pageEnd = ops.at(-1)?.seq ?? cursor
      for (const event of eventsFromOperations(ops)) {
        if (event.actor === actor || !matches(rule.filter, event)) continue
        // Grants are read for each event, so a revoke stops the rule at once.
        if (access.visible([event]).length === 0) continue
        try {
          this.graph.batch(actor, () => {
            rule.handle(event, access)
            this.saveCursor(rule, event.seq)
          })
        } catch (error) {
          // The rule's writes for this event rolled back. Skip the event so one
          // bad input cannot block the rule forever, and report it.
          this.saveCursor(rule, event.seq)
          this.onError(error, rule, event)
        }
        cursor = event.seq
      }
      if (pageEnd > cursor) {
        this.saveCursor(rule, pageEnd)
        cursor = pageEnd
      }
      // Loop until the log is drained, including the rule's own new writes (skipped above).
    }
  }
}

function cursorKey(rule: Rule): string {
  return `rule_cursor:${rule.id}`
}
