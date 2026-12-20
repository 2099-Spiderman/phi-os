// Starts the Core in a Worker, then measures how long a write made in frame A
// takes to reach a subscriber in frame B (Day 5 check, p95 over 1,000 writes).
import { broadcastTransport, CoreClient } from '../../src/index.ts'

interface Frame {
  client: CoreClient
  received: Map<string, number>
}

const worker = new Worker(new URL('./core-worker.ts', import.meta.url), { type: 'module' })
worker.postMessage({ db: 'frames.db', tab: 'frames' })
const ready = new Promise<void>((resolve, reject) => {
  worker.onmessage = (event) => {
    if (event.data?.leader) resolve()
    if (event.data?.error) reject(new Error(event.data.error))
  }
})

function frame(id: string): Promise<Frame> {
  const element = document.getElementById(id) as HTMLIFrameElement
  return new Promise((resolve) => {
    const check = () => {
      const f = (element.contentWindow as unknown as { phiFrame?: Frame } | null)?.phiFrame
      if (f) resolve(f)
      else setTimeout(check, 10)
    }
    check()
  })
}

async function measure(writes: number): Promise<number[]> {
  await ready
  // Day 6: each frame is an app and needs approved grants to write and to hear about tasks.
  const person = new CoreClient(broadcastTransport())
  for (const name of ['a', 'b']) {
    await person.installApp(
      {
        id: `app:frame-${name}`,
        name: `Frame ${name}`,
        version: '1.0.0',
        permissions: { read: ['task'], write: ['task'] },
      },
      { approve: true },
    )
  }
  const [a, b] = await Promise.all([frame('a'), frame('b')])
  await Promise.all([a.client.hello(), b.client.hello()])
  const latencies: number[] = []
  for (let i = 0; i < writes; i++) {
    const sentAt = performance.timeOrigin + performance.now()
    const item = await a.client.createItem({ type: 'task', title: `Frame write ${i}` })
    while (!b.received.has(item.id)) await new Promise((resolve) => setTimeout(resolve, 0))
    latencies.push((b.received.get(item.id) ?? 0) - sentAt)
  }
  return latencies
}

;(window as unknown as { measure: typeof measure }).measure = measure
