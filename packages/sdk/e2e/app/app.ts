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

;(window as unknown as { app: unknown }).app = { ready: phi.ready(), call, events }
