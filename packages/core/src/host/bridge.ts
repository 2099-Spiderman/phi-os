/**
 * The app bridge (Day 6): how an app in a sandboxed frame reaches the Core.
 *
 * Apps run in iframes on their own origin (Day 2 design, "How an app is
 * isolated"), so they cannot join the Core's BroadcastChannel, which only
 * same-origin code can use. The shell runs one bridge. When it mounts an app's
 * frame it registers that frame's window, its origin and its app id. From then
 * on, for every message:
 *
 *   - the sender must be a registered frame (`event.source`) on the origin it
 *     was registered with (`event.origin`); anything else is rejected. MDN:
 *     "always verify the sender's identity using the origin and possibly
 *     source properties", then "always verify the syntax of the received
 *     message" (Window.postMessage, Security concerns);
 *   - the message must be a well-formed request for a known method;
 *   - the bridge writes the actor itself: whatever the frame claims, its
 *     requests reach the Core as the app id it was mounted with. So an app
 *     cannot pretend to be the person or another app (Day 2 threat table:
 *     "Core binds each message channel to one app id at mount");
 *   - request ids are prefixed with a per-frame key, so one app can never
 *     collide with, or collect, another app's answers;
 *   - answers and events go back only to that frame, always to its exact
 *     origin, never `*`. Events are the ones the Core already filtered for the
 *     app's grants.
 *
 * The bridge is plain TypeScript against two small interfaces, so it is
 * tested in Node with fake windows as well as in real browsers.
 */
import {
  isMessage,
  type Message,
  methods,
  PROTOCOL_VERSION,
  type RequestMessage,
  type ResponseMessage,
} from './protocol.ts'
import type { Transport } from './transport.ts'

/** The part of a frame's `Window` the bridge uses. */
export interface FrameWindow {
  postMessage(message: unknown, targetOrigin: string): void
}

/** The parts of a `MessageEvent` the bridge reads. */
export interface IncomingMessage {
  data: unknown
  source: unknown
  origin: string
}

export type RejectReason = 'unregistered_frame' | 'wrong_origin' | 'malformed'

export interface AppBridgeOptions {
  /** The Core's channel (a BroadcastChannel in the shell). */
  transport: Transport
  /** Listens for messages posted to the shell window. Returns a function that stops. */
  listen(handler: (message: IncomingMessage) => void): () => void
  /** Told about every rejected message, for the shell's log and for tests. */
  onReject?: (reason: RejectReason, message: IncomingMessage) => void
}

/** A mounted frame, as `mount` returns it. */
export interface MountedFrame {
  readonly appId: string
  readonly origin: string
  unmount(): void
}

interface Frame {
  appId: string
  origin: string
  window: FrameWindow
  /** Prefix for this frame's request ids. */
  key: string
  /** The client id the Core answers to for this frame. */
  clientId: string
}

/** Longest request id the bridge forwards. CoreClient ids are 36-character UUIDs. */
const MAX_ID_LENGTH = 128
const knownMethods = new Set<string>(methods)

export class AppBridge {
  private readonly bySource = new Map<unknown, Frame>()
  private readonly byClient = new Map<string, Frame>()
  private readonly stopFrames: () => void
  private readonly stopCore: () => void

  constructor(private readonly options: AppBridgeOptions) {
    this.stopFrames = options.listen((message) => this.fromFrame(message))
    this.stopCore = options.transport.listen((message) => this.fromCore(message))
  }

  /**
   * Registers a frame. `origin` is the exact origin the app is served from,
   * like `https://notes.apps.phi.example`; `*` and `null` are refused, because
   * answers must only ever go to that origin.
   */
  mount(appId: string, window: FrameWindow, origin: string): MountedFrame {
    if (!/^app:[a-z][a-z0-9-]{0,62}$/.test(appId)) throw new Error(`Not an app id: ${appId}`)
    if (!/^https?:\/\/[^/\s]+$/.test(origin)) {
      throw new Error(`A frame needs an exact http(s) origin, not ${origin}`)
    }
    if (this.bySource.has(window)) throw new Error('This frame is already mounted')
    const frame: Frame = {
      appId,
      origin,
      window,
      key: crypto.randomUUID(),
      clientId: crypto.randomUUID(),
    }
    this.bySource.set(window, frame)
    this.byClient.set(frame.clientId, frame)
    return {
      appId,
      origin,
      unmount: () => {
        if (this.bySource.get(window) !== frame) return
        this.bySource.delete(window)
        this.byClient.delete(frame.clientId)
      },
    }
  }

  /** Apps currently mounted, by app id (one app may have several frames). */
  mounted(): string[] {
    return [...this.bySource.values()].map((frame) => frame.appId)
  }

  private fromFrame(message: IncomingMessage): void {
    const frame = this.bySource.get(message.source)
    if (!frame) {
      this.reject('unregistered_frame', message)
      return
    }
    if (message.origin !== frame.origin) {
      // The frame navigated somewhere else; whatever is there now is not the app.
      this.reject('wrong_origin', message)
      return
    }
    const data = message.data
    if (
      !isMessage(data) ||
      data.kind !== 'request' ||
      typeof data.id !== 'string' ||
      data.id.length === 0 ||
      data.id.length > MAX_ID_LENGTH ||
      typeof data.from !== 'string' ||
      data.from.length === 0 ||
      data.from.length > MAX_ID_LENGTH ||
      !knownMethods.has(data.method) ||
      !Array.isArray(data.args)
    ) {
      this.reject('malformed', message)
      return
    }
    const forwarded: RequestMessage = {
      phi: PROTOCOL_VERSION,
      kind: 'request',
      // Carries the frame's own client id, so the answer can be addressed back to it.
      id: `${frame.key}:${encodeURIComponent(data.from)}:${data.id}`,
      from: frame.clientId,
      actor: frame.appId,
      method: data.method,
      args: data.args,
    }
    this.options.transport.post(forwarded)
  }

  private fromCore(message: unknown): void {
    if (!isMessage(message)) return
    switch (message.kind) {
      case 'response': {
        const frame = this.byClient.get(message.to)
        if (!frame || !message.id.startsWith(`${frame.key}:`)) return
        const rest = message.id.slice(frame.key.length + 1)
        const split = rest.indexOf(':')
        if (split < 0) return
        this.send(frame, {
          ...message,
          to: decodeURIComponent(rest.slice(0, split)),
          id: rest.slice(split + 1),
        })
        return
      }
      case 'events':
        for (const frame of this.bySource.values()) {
          if (message.audience === frame.appId) {
            const { audience: _, ...forFrame } = message
            this.send(frame, forFrame)
          }
        }
        return
      case 'leader':
        for (const frame of this.bySource.values()) this.send(frame, message)
        return
      case 'request':
        return
    }
  }

  private send(frame: Frame, message: Message): void {
    try {
      frame.window.postMessage(message, frame.origin)
    } catch {
      // The frame is gone or navigating; it resends once it is back.
    }
  }

  private reject(reason: RejectReason, message: IncomingMessage): void {
    this.options.onReject?.(reason, message)
    // Tell a stranger why, at its own origin, if it sent a request with an id.
    // The answer carries no data, only the refusal.
    const data = message.data as Partial<RequestMessage> | null
    const source = message.source as Partial<FrameWindow> | null
    if (
      reason === 'unregistered_frame' &&
      isMessage(data) &&
      data.kind === 'request' &&
      typeof data.id === 'string' &&
      typeof data.from === 'string' &&
      /^https?:\/\//.test(message.origin) &&
      typeof source?.postMessage === 'function'
    ) {
      const refusal: ResponseMessage = {
        phi: PROTOCOL_VERSION,
        kind: 'response',
        id: data.id,
        to: data.from,
        ok: false,
        error: { code: 'unregistered_frame', message: 'This frame is not a mounted Phi app' },
      }
      try {
        source.postMessage(refusal, message.origin)
      } catch {
        // Nothing more to do for a stranger.
      }
    }
  }

  /** Stops the bridge. Mounted frames get no more answers or events. */
  close(): void {
    this.stopFrames()
    this.stopCore()
    this.bySource.clear()
    this.byClient.clear()
  }
}

/** Builds the transport an app frame uses to talk to the shell: `postMessage` to its parent. */
export function frameTransport(
  parent: FrameWindow,
  shellOrigin: string,
  listen: (handler: (message: IncomingMessage) => void) => () => void,
): Transport {
  if (!/^https?:\/\/[^/\s]+$/.test(shellOrigin)) {
    throw new Error(`The shell origin must be an exact http(s) origin, not ${shellOrigin}`)
  }
  const stops = new Set<() => void>()
  return {
    post: (message) => parent.postMessage(message, shellOrigin),
    listen: (handler) => {
      const stop = listen((message) => {
        // Only the shell, at its own origin, may talk to the app.
        if (message.source === parent && message.origin === shellOrigin) handler(message.data)
      })
      stops.add(stop)
      return () => {
        stops.delete(stop)
        stop()
      }
    },
    close: () => {
      for (const stop of stops) stop()
      stops.clear()
    },
  }
}
