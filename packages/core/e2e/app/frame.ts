// A frame with its own Core client. The subscriber frame records when each
// event arrives, on the clock all frames of the page share.
import { broadcastTransport, CoreClient } from '../../src/index.ts'

const name = new URL(location.href).searchParams.get('name') ?? 'frame'
const client = new CoreClient(broadcastTransport(), { actor: `app:frame-${name}` })
const received = new Map<string, number>()
client.subscribe({ topics: ['item.created'] }, (events) => {
  const at = performance.timeOrigin + performance.now()
  for (const event of events) received.set(event.id, at)
})
;(window as unknown as { phiFrame: unknown }).phiFrame = { client, received }
