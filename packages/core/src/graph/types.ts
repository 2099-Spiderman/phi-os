/**
 * The six starting item types and the ten link names from the Day 2 design.
 * Each type's props are checked by a Zod schema on every write, so a bad value
 * is rejected before it reaches the database.
 */
import { z } from 'zod'

const email = z.email()
/** ISO 8601 date (2026-12-19) or date-time with offset (2026-12-19T10:00:00+05:30). */
const dateOrDateTime = z.union([z.iso.date(), z.iso.datetime({ offset: true })])
const dateTime = z.iso.datetime({ offset: true })

export const itemTypes = {
  person: z.strictObject({
    name: z.string().min(1),
    emails: z.array(email).default([]),
    phones: z.array(z.string().min(3)).default([]),
    org: z.string().min(1).optional(),
  }),
  note: z.strictObject({
    /**
     * Plain text of the note (Day 5). Rules such as the TODO rule read it and
     * search indexes it. When the Notes app stores rich text as a Yjs document
     * (Week 2), this stays as its plain-text mirror.
     */
    text: z.string().max(1_000_000).optional(),
  }),
  task: z.strictObject({
    status: z.enum(['todo', 'doing', 'done']).default('todo'),
    due: dateOrDateTime.optional(),
    priority: z.enum(['low', 'normal', 'high']).default('normal'),
    done_at: dateTime.optional(),
  }),
  event: z
    .strictObject({
      start: dateOrDateTime,
      end: dateOrDateTime,
      location: z.string().optional(),
      /** An RFC 5545 RRULE, for example FREQ=WEEKLY;BYDAY=MO. */
      recurrence: z.string().startsWith('FREQ=').optional(),
    })
    .refine((e) => e.end >= e.start, { message: 'end must not be before start', path: ['end'] }),
  file: z.strictObject({
    mime: z.string().regex(/^[\w.+-]+\/[\w.+-]+$/),
    size: z.int().nonnegative(),
    /** SHA-256 of the contents, hex. The blob is stored under this name. */
    hash: z.string().regex(/^[0-9a-f]{64}$/),
    blob_ref: z.string().min(1),
  }),
  message: z.strictObject({
    channel: z.enum(['email', 'slack', 'chat', 'sms']),
    sent_at: dateTime,
    thread_key: z.string().optional(),
    snippet: z.string().max(2000).optional(),
  }),
} as const

export type ItemType = keyof typeof itemTypes
export type ItemProps<T extends ItemType> = z.output<(typeof itemTypes)[T]>
export type ItemPropsInput<T extends ItemType> = z.input<(typeof itemTypes)[T]>

export function isItemType(value: string): value is ItemType {
  return Object.hasOwn(itemTypes, value)
}

/** `*` means any item type. Types not registered yet (project) are allowed for later. */
type Ends = readonly (ItemType | 'project' | '*')[]

export interface LinkSpec {
  from: Ends
  to: Ends
  /** Label shown on the target, so the graph reads naturally both ways. */
  inverse: string
  /** Label shown on the source. */
  label: string
}

export const linkTypes = {
  mentions: { from: ['note'], to: ['person'], label: 'mentions', inverse: 'mentioned in' },
  created_from: {
    from: ['task'],
    to: ['note', 'message'],
    label: 'created from',
    inverse: 'created',
  },
  assigned_to: { from: ['task'], to: ['person'], label: 'assigned to', inverse: 'assigned' },
  attended_by: { from: ['event'], to: ['person'], label: 'attended by', inverse: 'attended' },
  notes_for: { from: ['note'], to: ['event'], label: 'notes for', inverse: 'has notes' },
  scheduled_in: { from: ['task'], to: ['event'], label: 'scheduled in', inverse: 'has scheduled' },
  attached_to: {
    from: ['file'],
    to: ['event', 'message', 'task'],
    label: 'attached to',
    inverse: 'has attachment',
  },
  sent_by: { from: ['message'], to: ['person'], label: 'sent by', inverse: 'sent' },
  about: { from: ['*'], to: ['person', 'project'], label: 'about', inverse: 'related' },
  converted_from: { from: ['*'], to: ['*'], label: 'converted from', inverse: 'converted to' },
} as const satisfies Record<string, LinkSpec>

export type LinkName = keyof typeof linkTypes

export function isLinkName(value: string): value is LinkName {
  return Object.hasOwn(linkTypes, value)
}

export function linkAllows(name: LinkName, fromType: string, toType: string): boolean {
  const spec: LinkSpec = linkTypes[name]
  const ok = (ends: Ends, type: string) => ends.some((end) => end === '*' || end === type)
  return ok(spec.from, fromType) && ok(spec.to, toType)
}

/**
 * Words from an item's props that search should find, besides its title.
 * Note text joins it from Day 5 (the plain-text mirror of the note).
 */
export function searchText(type: ItemType, props: Record<string, unknown>): string {
  const parts: unknown[] = []
  if (type === 'person') parts.push(props.name, props.org, ...((props.emails as string[]) ?? []))
  if (type === 'event') parts.push(props.location)
  if (type === 'file') parts.push(props.mime)
  if (type === 'message') parts.push(props.snippet)
  if (type === 'note') parts.push(props.text)
  return parts.filter((p): p is string => typeof p === 'string' && p.length > 0).join(' ')
}
