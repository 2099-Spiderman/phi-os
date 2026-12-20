// The Core for the Day 6 shell test page: leader election, the graph on OPFS,
// the TODO rule, and the device identity kept in IndexedDB.
import {
  indexedDbKeyStore,
  loadDeviceIdentity,
  openGraph,
  RuleRunner,
  serveAsLeader,
  todoRule,
} from '@phi/core'

self.addEventListener(
  'message',
  (event: MessageEvent<{ db: string; tab: string }>) => {
    const { db, tab } = event.data
    serveAsLeader({
      open: () => openGraph({ name: db }),
      identify: async (graph) => (await loadDeviceIdentity(graph, indexedDbKeyStore())).info(),
      leaderId: tab,
      onLeader: (host) => {
        new RuleRunner(host.graph, [todoRule]).start()
        postMessage({ leader: tab })
      },
    }).catch((error: unknown) => postMessage({ error: String(error) }))
  },
  { once: true },
)
