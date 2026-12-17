// One per tab: waits to become the Core leader (Web Lock), then owns the
// database on OPFS and serves every tab and frame over BroadcastChannel.
// The page sends { db, tab } first.
import { openGraph, RuleRunner, serveAsLeader, todoRule } from '../../src/index.ts'

self.addEventListener(
  'message',
  (event: MessageEvent<{ db: string; tab: string }>) => {
    const { db, tab } = event.data
    serveAsLeader({
      open: () => openGraph({ name: db }),
      leaderId: tab,
      onLeader: (host) => {
        new RuleRunner(host.graph, [todoRule]).start()
        postMessage({ leader: tab })
      },
    }).catch((error: unknown) => postMessage({ error: String(error) }))
  },
  { once: true },
)
