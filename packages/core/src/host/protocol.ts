/**
 * The message envelope between the Phi Core and the tabs and frames that use
 * it (Day 5). BroadcastChannel moves messages but defines no protocol (MDN,
 * Broadcast Channel API), so Phi defines this small one, with a version number
 * so a future Phi can tell old messages apart instead of misreading them.
 */
import type { PhiEvent } from '../events/events.ts'

export const PROTOCOL_VERSION = 1

/** What a tab or frame may ask the Core. Day 6 adds a permission check to every one. */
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
])

export interface RequestMessage {
  phi: typeof PROTOCOL_VERSION
  kind: 'request'
  /** Unique per request. A resend after a leader change reuses it. */
  id: string
  /** The sending client, so only it takes the answer. */
  from: string
  /** Who the write is for, such as `user` or `app:tasks`. Checked against grants on Day 6. */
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
  events: PhiEvent[]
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
