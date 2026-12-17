/**
 * The transport port (Day 2 decision 7): how messages move between the Core and
 * the tabs and frames that use it. In browsers (and Node, which has the same
 * API) it is a BroadcastChannel; tests can pass any object with this shape.
 */
export interface Transport {
  /** Sends to every other endpoint on the channel (not back to this one). */
  post(message: unknown): void
  /** Listens for messages from other endpoints. Returns a function that stops listening. */
  listen(handler: (message: unknown) => void): () => void
  close(): void
}

export const DEFAULT_CHANNEL = 'phi-core'

/** A transport on a BroadcastChannel: every tab, frame and worker of the origin with the same name. */
export function broadcastTransport(name: string = DEFAULT_CHANNEL): Transport {
  const channel = new BroadcastChannel(name)
  return {
    post: (message) => channel.postMessage(message),
    listen: (handler) => {
      const listener = (event: MessageEvent) => handler(event.data)
      channel.addEventListener('message', listener)
      return () => channel.removeEventListener('message', listener)
    },
    close: () => channel.close(),
  }
}
