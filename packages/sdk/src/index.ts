/**
 * The Phi SDK (Days 5 and 6): the only way an app talks to the Phi Core.
 *
 * An app runs in a sandboxed frame on its own origin. `connect()` sends its
 * requests to the shell with `postMessage`, to the shell's exact origin only,
 * and listens only to the shell's window at that origin. The shell's app
 * bridge checks that the frame is a mounted app, stamps the app's id on every
 * request, and the Core checks the app's grants. So an app sees and changes
 * only what the person approved in its manifest.
 *
 * Day 6 covers the Day 2 SDK groups `items`, `links`, `events` and `search`,
 * plus `permissions.mine()` so an app can adapt to what it was granted.
 * `actions` (Day 16) and `shell` (Week 2) are added on their days.
 */
import {
  CoreClient,
  type CoreClientOptions,
  type EventFilter,
  frameTransport,
  type Grants,
  type IncomingMessage,
  type Item,
  type ItemPatch,
  type ItemType,
  type Link,
  type LinkName,
  type LinkView,
  type NewItem,
  type PhiEvent,
  type SearchHit,
} from '@phi/core/client'

export const PHI_SDK_VERSION = '0.1.0'

export { CoreError } from '@phi/core/client'
export type {
  EventFilter,
  Grants,
  Item,
  ItemPatch,
  ItemType,
  Link,
  LinkName,
  LinkView,
  NewItem,
  PhiEvent,
  SearchHit,
}

export interface ConnectOptions {
  /**
   * The shell's exact origin. Default: the `phiShell` query parameter the
   * shell puts on the app's URL when it mounts the frame.
   */
  shellOrigin?: string
  /** The app's own window. Default: the global `window`. */
  window?: Window
  /** Request timing, mostly for tests. */
  retryMs?: CoreClientOptions['retryMs']
  timeoutMs?: CoreClientOptions['timeoutMs']
}

export interface Phi {
  items: {
    get(id: string): Promise<Item | null>
    list(options?: { type?: ItemType; limit?: number }): Promise<Item[]>
    create(input: NewItem): Promise<Item>
    update(id: string, patch: ItemPatch): Promise<Item>
    delete(id: string): Promise<void>
  }
  links: {
    add(fromId: string, name: LinkName, toId: string): Promise<Link>
    remove(linkId: string): Promise<void>
    list(itemId: string, name?: LinkName): Promise<LinkView[]>
  }
  events: {
    /** Calls `handler` with batches of matching events the app may see. Returns an unsubscribe function. */
    subscribe(filter: EventFilter, handler: (events: PhiEvent[]) => void): () => void
  }
  search: {
    query(text: string, options?: { types?: ItemType[]; limit?: number }): Promise<SearchHit[]>
  }
  permissions: {
    /** What this app may do right now. */
    mine(): Promise<Grants | 'all'>
  }
  /** Undoes one of this app's own batches. */
  undo(batchId: string): Promise<string>
  /** Waits until the shell and the Core answer. */
  ready(): Promise<void>
  close(): void
}

/** Connects an app frame to Phi through the shell. */
export function connect(options: ConnectOptions = {}): Phi {
  const win = options.window ?? window
  const shellOrigin =
    options.shellOrigin ?? new URL(win.location.href).searchParams.get('phiShell') ?? ''
  if (win.parent === win) throw new Error('A Phi app must run inside the Phi shell')
  const transport = frameTransport(win.parent, shellOrigin, (handler) => {
    const listener = (event: MessageEvent) =>
      handler({ data: event.data, source: event.source, origin: event.origin } as IncomingMessage)
    win.addEventListener('message', listener)
    return () => win.removeEventListener('message', listener)
  })
  const client = new CoreClient(transport, {
    ...(options.retryMs !== undefined && { retryMs: options.retryMs }),
    ...(options.timeoutMs !== undefined && { timeoutMs: options.timeoutMs }),
  })
  return {
    items: {
      get: (id) => client.getItem(id),
      list: (o) => client.listItems(o),
      create: (input) => client.createItem(input),
      update: (id, patch) => client.updateItem(id, patch),
      delete: (id) => client.deleteItem(id),
    },
    links: {
      add: (fromId, name, toId) => client.addLink(fromId, name, toId),
      remove: (linkId) => client.removeLink(linkId),
      list: (itemId, name) => client.linksOf(itemId, name),
    },
    events: { subscribe: (filter, handler) => client.subscribe(filter, handler) },
    search: { query: (text, o) => client.search(text, o) },
    permissions: { mine: () => client.myGrants() },
    undo: (batchId) => client.undo(batchId),
    ready: async () => {
      await client.hello()
    },
    close: () => {
      client.close()
      transport.close()
    },
  }
}
