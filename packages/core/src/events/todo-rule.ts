/**
 * The TODO rule (Day 5, use case 1 "meeting to action", core only).
 *
 * When a note gains a line like `TODO: send pricing to Rahul`, the rule makes
 * a task "Send pricing to Rahul", links it `created_from` the note, and, if
 * exactly one person in the graph is named in the line, `assigned_to` them.
 *
 * - Each TODO line becomes one task, once. The task remembers its line (as its
 *   source key), so editing the note again, or the rule running twice after a
 *   crash, never makes a duplicate. If the person deletes the task, the rule
 *   does not bring it back.
 * - It never guesses a person. If no person or more than one person matches,
 *   the task is made without an assignee.
 */
import type { Item, SearchHit } from '../graph/graph.ts'
import type { ItemType } from '../graph/types.ts'
import type { GraphAccess } from '../permissions/access.ts'
import type { Rule } from './rules.ts'

/**
 * `TODO send x`, `TODO: send x`, `- TODO - send x`, `* [ ] TODO: send x`, `Todo: send x`.
 * A lower-case "todo" needs a colon, so "Todo list for the week" is not a task.
 */
const TODO_LINE =
  /^\s*(?:[-*•]\s*)?(?:\[\s?\]\s*)?(?:TODO\b\s*[:\-–]?|[Tt]odo\s*:)\s*([^\s:\-–].*?)\s*$/

/** Single letters never count as a name. Names must match a whole word, so "to" never finds "Tobias". */
const MIN_NAME_LENGTH = 2

export const TODO_RULE_ID = 'todo'

export const todoRule: Rule = {
  id: TODO_RULE_ID,
  name: 'TODO lines in notes become tasks',
  // Reads notes and people, makes tasks and links them. It reads tasks only to
  // find the ones it already made, so it never makes one twice.
  grants: {
    read: ['note', 'person', 'task'],
    write: ['task'],
    links: ['created_from', 'assigned_to'],
  },
  filter: { topics: ['item.created', 'item.updated'], itemTypes: ['note'] },
  handle(event, graph) {
    if (event.topic === 'item.updated' && !event.changedFields?.includes('props.text')) return
    const note = graph.getItem(event.id)
    if (!note || note.deleted || note.type !== 'note') return
    const text = typeof note.props.text === 'string' ? note.props.text : ''
    for (const line of todoLines(text)) createTask(graph, note, line)
  },
}

/** The action text of every TODO line, in order, without repeats. */
export function todoLines(text: string): string[] {
  const lines: string[] = []
  for (const raw of text.split(/\r?\n/)) {
    const match = TODO_LINE.exec(raw)
    const action = match?.[1]?.trim()
    if (action && !lines.includes(action)) lines.push(action)
  }
  return lines
}

function createTask(graph: GraphAccess, note: Item, action: string): void {
  const origin = `rule:${TODO_RULE_ID}`
  // One task per note line, ever: the source key is the note id plus the line.
  const sourceKey = `${note.id}#${action.toLowerCase().replace(/\s+/g, ' ')}`
  if (graph.findBySource(origin, sourceKey)) return
  const title = action.charAt(0).toUpperCase() + action.slice(1)
  const task = graph.createItem({ type: 'task', title, origin, sourceKey })
  graph.addLink(task.id, 'created_from', note.id)
  const person = onePersonNamedIn(graph, action)
  if (person) graph.addLink(task.id, 'assigned_to', person.id)
}

/**
 * The single person whose name or email name is a whole word of the line.
 * "Rahul" matches Rahul Mehta and rahul@acme.test; "Rah" does not.
 */
export function onePersonNamedIn(
  graph: { search(text: string, options: { types?: ItemType[]; limit?: number }): SearchHit[] },
  line: string,
): Item | undefined {
  const words = new Set(
    (line.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length >= MIN_NAME_LENGTH),
  )
  const found = new Map<string, Item>()
  for (const word of words) {
    for (const { item } of graph.search(word, { types: ['person'], limit: 20 })) {
      if (namesOf(item).has(word)) found.set(item.id, item)
    }
  }
  return found.size === 1 ? [...found.values()][0] : undefined
}

function namesOf(person: Item): Set<string> {
  const names = new Set<string>()
  const add = (value: unknown) => {
    if (typeof value !== 'string') return
    for (const word of value.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) names.add(word)
  }
  add(person.title)
  add(person.props.name)
  const emails = Array.isArray(person.props.emails) ? person.props.emails : []
  for (const email of emails) {
    if (typeof email === 'string') add(email.split('@')[0]?.replace(/[._-]+/g, ' '))
  }
  return names
}
