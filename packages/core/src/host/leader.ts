/**
 * Leader election (Day 5): exactly one Core owns the database at a time.
 *
 * Every tab starts a Core Worker, and every Worker asks for the same Web Lock.
 * The first gets it and opens the database; the others wait in the lock's
 * queue. When the leader's tab closes, the browser releases its lock and the
 * next waiting Worker becomes leader (Day 2 design, "Across tabs and windows").
 * Node has the same Web Locks API, so the same code runs outside browsers.
 */
import type { Graph } from '../graph/graph.ts'
import type { DeviceIdentityInfo } from '../identity/device.ts'
import { CoreHost, type CoreHostOptions } from './server.ts'
import { broadcastTransport, type Transport } from './transport.ts'

export const LEADER_LOCK = 'phi-core-leader'

export interface LeaderOptions extends CoreHostOptions {
  /** Opens the graph once this endpoint is leader. Retried while the old leader lets go of the file. */
  open: () => Promise<Graph>
  /**
   * Loads (on first run, makes) this device's identity once the graph is open,
   * for example `(g) => loadDeviceIdentity(g, indexedDbKeyStore()).then((d) => d.info())`.
   */
  identify?: (graph: Graph) => Promise<DeviceIdentityInfo>
  /** Default: a BroadcastChannel transport named `phi-core`. */
  transport?: () => Transport
  /** Default: `navigator.locks`. */
  locks?: LockManager
  /** Default: `phi-core-leader`. */
  lockName?: string
  /** Called once this endpoint is serving as leader. */
  onLeader?: (host: CoreHost) => void
  /** Aborting stops serving (or stops waiting) and releases the lock. */
  signal?: AbortSignal
  /** How long to keep retrying `open` while the previous leader's file handles close. Default 10 s. */
  openTimeoutMs?: number
}

/**
 * Waits to become leader, then serves the Core until `signal` aborts. The
 * returned promise settles when this endpoint stops (or never, if it is never
 * aborted, which is the normal case for a tab's Worker).
 */
export async function serveAsLeader(options: LeaderOptions): Promise<void> {
  const locks = options.locks ?? (globalThis.navigator as Navigator | undefined)?.locks
  if (!locks) throw new Error('Phi needs the Web Locks API to choose a leader')
  const { signal } = options
  try {
    await locks.request(
      options.lockName ?? LEADER_LOCK,
      signal ? { mode: 'exclusive', signal } : { mode: 'exclusive' },
      async () => {
        const graph = await openWithRetry(options.open, options.openTimeoutMs ?? 10_000)
        const identity = options.identify ? await options.identify(graph) : options.identity
        const transport = (options.transport ?? broadcastTransport)()
        const host = new CoreHost(graph, transport, {
          ...options,
          ...(identity !== undefined && { identity }),
        })
        options.onLeader?.(host)
        await new Promise<void>((resolve) => {
          if (signal?.aborted) resolve()
          signal?.addEventListener('abort', () => resolve(), { once: true })
        })
        host.close()
        transport.close()
        graph.close()
      },
    )
  } catch (error) {
    // Aborting while still waiting in the queue rejects with an AbortError; that is a normal stop.
    if (!signal?.aborted) throw error
  }
}

/**
 * The previous leader's Worker may need a moment to release the database file
 * after its tab closes, so opening is retried with a short backoff.
 */
async function openWithRetry(open: () => Promise<Graph>, timeoutMs: number): Promise<Graph> {
  const giveUp = Date.now() + timeoutMs
  let wait = 25
  for (;;) {
    try {
      return await open()
    } catch (error) {
      if (Date.now() + wait > giveUp) throw error
      await new Promise((resolve) => setTimeout(resolve, wait))
      wait = Math.min(wait * 2, 500)
    }
  }
}
