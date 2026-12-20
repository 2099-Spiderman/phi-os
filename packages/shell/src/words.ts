/**
 * Plain words for what an app asks to do (Day 8), for the approval dialog.
 * The person decides from these lines, so each says what the app could do
 * with their things, never a type name or a link name.
 */
import type { Grants, ItemType, LinkName } from '@phi/core/client'

const plural: Record<ItemType, string> = {
  person: 'people',
  note: 'notes',
  task: 'tasks',
  event: 'calendar events',
  file: 'files',
  message: 'messages',
}

const linkWords: Record<LinkName, string> = {
  mentions: 'mark people as mentioned in notes',
  created_from: 'record which note or message a task came from',
  assigned_to: 'assign tasks to people',
  attended_by: 'add people to calendar events',
  notes_for: 'attach notes to calendar events',
  scheduled_in: 'schedule tasks into calendar events',
  attached_to: 'attach files to events, messages and tasks',
  sent_by: 'record who sent a message',
  about: 'mark what an item is about',
  converted_from: 'turn one kind of item into another',
}

/** "a", "a and b", "a, b and c". */
export function listOf(words: readonly string[]): string {
  if (words.length <= 1) return words[0] ?? ''
  return `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`
}

/** One line per kind of access, in the order a person cares about. */
export function describeGrants(grants: Partial<Grants>): string[] {
  const lines: string[] = []
  const read = grants.read ?? []
  const write = grants.write ?? []
  if (read.length > 0) lines.push(`See your ${listOf(read.map((t) => plural[t]))}`)
  if (write.length > 0) lines.push(`Add, change and delete ${listOf(write.map((t) => plural[t]))}`)
  for (const name of grants.links ?? []) {
    const words = linkWords[name]
    lines.push(words.charAt(0).toUpperCase() + words.slice(1))
  }
  if (lines.length === 0) lines.push('Nothing in your data. It can only show its own page.')
  return lines
}
