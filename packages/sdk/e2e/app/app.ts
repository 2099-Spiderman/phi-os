// A Phi app in a sandboxed frame on another origin. It uses only the SDK.
import { connect, type PhiEvent } from '../../src/index.ts'

const phi = connect({ retryMs: 100, timeoutMs: 3000 })
const events: PhiEvent[] = []
phi.events.subscribe({}, (batch) => events.push(...batch))

type Group = 'items' | 'links' | 'search' | 'permissions'

/** Calls one SDK function, like call('items', 'create', {...}), and returns its answer or error code. */
async function call(group: Group, name: string, ...args: unknown[]) {
  const fn = (phi[group] as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[name]
  try {
    if (!fn) throw new Error(`No SDK call ${group}.${name}`)
    return { ok: true, value: await fn(...args) }
  } catch (error) {
    return { ok: false, code: (error as { code?: string }).code ?? String(error) }
  }
}

// Day 7 baseline: when each new item's event arrived here, on the clock all frames share.
const received: Record<string, number> = {}
phi.events.subscribe({ topics: ['item.created'] }, (batch) => {
  const at = performance.timeOrigin + performance.now()
  for (const event of batch) received[event.id] ??= at
})

/** Creates `count` tasks, one every `gapMs`, and returns when each was sent. */
async function burst(count: number, gapMs: number) {
  const sent: Record<string, number> = {}
  for (let i = 0; i < count; i++) {
    const at = performance.timeOrigin + performance.now()
    const item = await phi.items.create({ type: 'task', title: `Bridge write ${i}` })
    sent[item.id] = at
    await new Promise((resolve) => setTimeout(resolve, gapMs))
  }
  return sent
}

const ready = phi.ready()
// A frame the shell never mounted is refused; the test reads that from `call`, so no stray error here.
ready.catch(() => {})

;(window as unknown as { app: unknown }).app = { ready, call, events, received, burst }
