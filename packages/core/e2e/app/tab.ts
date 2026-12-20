// A Phi tab: starts its own Core Worker (which may or may not become leader)
// and a client that talks to whichever Core leads. Exposed as window.phi.
import { broadcastTransport, CoreClient, type PhiEvent } from '../../src/index.ts'

const params = new URL(location.href).searchParams
const tab = params.get('tab') ?? 'tab'
const worker = new Worker(new URL('./core-worker.ts', import.meta.url), { type: 'module' })
worker.postMessage({ db: params.get('db') ?? 'tabs.db', tab })
const state = {
  tab,
  leader: false,
  error: undefined as string | undefined,
  events: [] as PhiEvent[],
  // A Phi tab is the person's own page (same origin as the Core), so it acts as `user`.
  client: new CoreClient(broadcastTransport()),
}
worker.onmessage = (event) => {
  if (event.data?.leader) state.leader = true
  if (event.data?.error) state.error = event.data.error
}
worker.onerror = (event) => {
  state.error = event.message
}
state.client.subscribe({}, (events) => state.events.push(...events))
;(window as unknown as { phi: typeof state }).phi = state
