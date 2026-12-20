/**
 * The Phi Core, one per tab (Day 8 wires the Days 4 to 6 Core into the shell).
 * Every tab starts this Worker; the one that wins the Web Lock opens the graph
 * on OPFS and serves all tabs. If that tab closes, the next one takes over.
 */
import {
  indexedDbKeyStore,
  loadDeviceIdentity,
  openGraph,
  RuleRunner,
  serveAsLeader,
  todoRule,
} from '@phi/core'

const tab = crypto.randomUUID()

serveAsLeader({
  open: () => openGraph({ name: 'phi.db' }),
  identify: async (graph) => (await loadDeviceIdentity(graph, indexedDbKeyStore())).info(),
  leaderId: tab,
  onLeader: (host) => {
    new RuleRunner(host.graph, [todoRule]).start()
    postMessage({ leader: true })
  },
}).catch((error: unknown) => postMessage({ error: String(error) }))
