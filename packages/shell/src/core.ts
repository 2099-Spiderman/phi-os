/**
 * Starts this tab's part of Phi (Day 8): the Core Worker, the person's
 * client, and the app bridge that app frames talk through.
 */
import { AppBridge, broadcastTransport, CoreClient, type IncomingMessage } from '@phi/core/client'

export interface Phi {
  /** The person: Phi's own pages act as `user`. */
  person: CoreClient
  bridge: AppBridge
  /** Resolves once a Core (this tab's or another's) answers. */
  ready: Promise<void>
  /** True while this tab's Worker is the leader. For the status line and tests. */
  isLeader(): boolean
  /** Set if the Core Worker failed to start. */
  error(): string | undefined
}

export function startPhi(onReject?: (reason: string) => void): Phi {
  const worker = new Worker(new URL('./core-worker.ts', import.meta.url), { type: 'module' })
  let leader = false
  let error: string | undefined
  worker.addEventListener(
    'message',
    (event: MessageEvent<{ leader?: boolean; error?: string }>) => {
      if (event.data?.leader) leader = true
      if (event.data?.error) error = event.data.error
    },
  )
  worker.addEventListener('error', (event) => {
    error = event.message || 'The Phi Core could not start'
  })

  const person = new CoreClient(broadcastTransport())
  const bridge = new AppBridge({
    transport: broadcastTransport(),
    listen: (handler) => {
      const listener = (event: MessageEvent) =>
        handler({ data: event.data, source: event.source, origin: event.origin } as IncomingMessage)
      window.addEventListener('message', listener)
      return () => window.removeEventListener('message', listener)
    },
    ...(onReject && { onReject: (reason) => onReject(reason) }),
  })
  const ready = person.hello().then(() => undefined)
  return { person, bridge, ready, isLeader: () => leader, error: () => error }
}
