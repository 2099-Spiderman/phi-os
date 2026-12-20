/**
 * The message envelope between the Phi Core and the tabs and frames that use
 * it (Day 5). BroadcastChannel moves messages but defines no protocol (MDN,
 * Broadcast Channel API), so Phi defines this small one, with a version number
 * so a future Phi can tell old messages apart instead of misreading them.
 */
import type { PhiEvent } from '../events/events.ts'

/**
 * Version 2 (Day 6): events are addressed to one actor (`audience`) after the
 * Core has filtered them by that actor's grants, `eventsSince` answers with a
 * page that says how far it looked, and the permission and identity methods
 * join. Version 1 messages are ignored, never misread.
 */
export const PROTOCOL_VERSION = 2

/** What a tab or frame may ask the Core. Every one is checked against the asker's grants (Day 6). */
export const methods = [
  'hello',
  'getItem',
  'listItems',
  'search',
  'linksOf',
  'eventsSince',
  'createItem',
  'updateItem',
  'deleteItem',
  'addLink',
  'removeLink',
  'undo',
  // Day 6
  'myGrants',
  'permissions',
  'installApp',
  'approveApp',
  'revokeGrant',
  'uninstallApp',
  'identity',
  // Day 7
  'exportGraph',
] as const

export type Method = (typeof methods)[number]

/** Methods that change the graph. Their answers are kept so a resend is applied once. */
export const writeMethods: ReadonlySet<Method> = new Set([
  'createItem',
  'updateItem',
  'deleteItem',
  'addLink',
  'removeLink',
  'undo',
  'installApp',
  'approveApp',
  'revokeGrant',
  'uninstallApp',
])

/**
 * Methods only the person (`user`, the shell) may call: seeing and changing
 * grants, and the device identity. An app calling one gets `permission_denied`.
 */
export const trustedMethods: ReadonlySet<Method> = new Set([
  'permissions',
  'installApp',
  'approveApp',
  'revokeGrant',
  'uninstallApp',
  'identity',
  'exportGraph',
])

export interface RequestMessage {
  phi: typeof PROTOCOL_VERSION
  kind: 'request'
  /** Unique per request. A resend after a leader change reuses it. */
  id: string
  /** The sending client, so only it takes the answer. */
  from: string
  /**
   * Who is asking, such as `user` or `app:tasks`; every request is checked
   * against this actor's grants. Only same-origin, trusted code can post on
   * the Core's channel. Apps live on another origin and reach the Core only
   * through the app bridge, which writes this field itself (bridge.ts).
   */
  actor: string
  method: Method
  args: unknown[]
}

export interface ResponseMessage {
  phi: typeof PROTOCOL_VERSION
  kind: 'response'
  id: string
  to: string
  ok: boolean
  value?: unknown
  error?: { code: string; message: string }
}

export interface EventsMessage {
  phi: typeof PROTOCOL_VERSION
  kind: 'events'
  /** The actor these events were filtered for. Clients of other actors ignore them. */
  audience?: string
  events: PhiEvent[]
  /** Every operation up to this seq has been checked, including ones filtered out. */
  throughSeq: number
}

/** Sent by a Core when it becomes leader, so waiting clients resend and catch up at once. */
export interface LeaderMessage {
  phi: typeof PROTOCOL_VERSION
  kind: 'leader'
  leaderId: string
  lastSeq: number
}

export type Message = RequestMessage | ResponseMessage | EventsMessage | LeaderMessage

const kinds = new Set(['request', 'response', 'events', 'leader'])

/** True for a well-formed message of this protocol version. Anything else is ignored. */
export function isMessage(data: unknown): data is Message {
  if (typeof data !== 'object' || data === null) return false
  const m = data as Record<string, unknown>
  return m.phi === PROTOCOL_VERSION && typeof m.kind === 'string' && kinds.has(m.kind)
}

/** The answer to `hello`. */
export interface HelloAnswer {
  protocol: typeof PROTOCOL_VERSION
  leaderId: string
  lastSeq: number
}
