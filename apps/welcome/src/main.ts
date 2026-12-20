/**
 * Welcome (Day 8): a small first-party app that proves the path every app
 * takes. It runs in a sandboxed frame on its own origin, connects through the
 * SDK, reads only what its manifest was granted, and updates live from events.
 */
import { connect, type ItemType } from '@phi/sdk'
import './styles.css'

const phi = connect()
const kinds: { type: ItemType; label: string; one: string }[] = [
  { type: 'task', label: 'tasks', one: 'task' },
  { type: 'note', label: 'notes', one: 'note' },
  { type: 'person', label: 'people', one: 'person' },
]
const counts = document.querySelector('#counts') as HTMLUListElement
const grants = document.querySelector('#grants') as HTMLParagraphElement

/** Counts up to 1,000 per type; enough for a welcome page. */
async function refresh() {
  const lines = await Promise.all(
    kinds.map(async ({ type, label, one }) => {
      const items = await phi.items.list({ type, limit: 1000 }).catch(() => undefined)
      const li = document.createElement('li')
      li.dataset.type = type
      li.textContent =
        items === undefined
          ? `${label}: not shared with Welcome`
          : items.length >= 1000
            ? `1,000+ ${label}`
            : `${items.length} ${items.length === 1 ? one : label}`
      return li
    }),
  )
  counts.replaceChildren(...lines)
}

let pending: ReturnType<typeof setTimeout> | undefined
phi.events.subscribe({ topics: ['item.created', 'item.deleted', 'item.updated'] }, () => {
  // Many changes at once (an import) refresh once.
  clearTimeout(pending)
  pending = setTimeout(() => void refresh(), 50)
})

/** "a", "a and b", "a, b and c". */
function listOf(words: string[]): string {
  return words.length <= 1
    ? (words[0] ?? '')
    : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`
}

async function start() {
  await phi.ready()
  const mine = await phi.permissions.mine()
  grants.textContent =
    mine === 'all'
      ? 'Everything.'
      : mine.read.length === 0
        ? 'Nothing yet.'
        : `It can read your ${listOf(mine.read.map((t) => kinds.find((k) => k.type === t)?.label ?? t))}. It cannot change anything.`
  await refresh()
  document.body.dataset.ready = 'true'
}

start().catch((error: unknown) => {
  grants.textContent = `Welcome could not reach Phi: ${String((error as Error).message ?? error)}`
})
