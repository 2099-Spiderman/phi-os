// Day 6 test shell: starts the Core, installs one app, and mounts it in a
// sandboxed frame served from a second origin. A second frame of the same app
// URL is never mounted: the bridge must reject everything it sends.
import {
  AppBridge,
  broadcastTransport,
  CoreClient,
  type IncomingMessage,
  type RejectReason,
} from '@phi/core'

const params = new URL(location.href).searchParams
const appsOrigin = params.get('apps') ?? ''
const worker = new Worker(new URL('./core-worker.ts', import.meta.url), { type: 'module' })
worker.postMessage({ db: params.get('db') ?? 'apps.db', tab: 'shell' })

const person = new CoreClient(broadcastTransport())
const rejected: RejectReason[] = []
const bridge = new AppBridge({
  transport: broadcastTransport(),
  listen: (handler) => {
    const listener = (event: MessageEvent) =>
      handler({ data: event.data, source: event.source, origin: event.origin } as IncomingMessage)
    window.addEventListener('message', listener)
    return () => window.removeEventListener('message', listener)
  },
  onReject: (reason) => rejected.push(reason),
})

function frame(name: string): HTMLIFrameElement {
  const element = document.createElement('iframe')
  element.name = name
  element.title = name
  // Scripts run, and the app keeps its own (other) origin; nothing else is allowed.
  element.setAttribute('sandbox', 'allow-scripts allow-same-origin')
  element.src = `${appsOrigin}/app.html?name=${name}&phiShell=${encodeURIComponent(location.origin)}`
  document.body.append(element)
  return element
}

async function start() {
  await person.installApp(
    {
      id: 'app:tasks',
      name: 'Tasks',
      version: '1.0.0',
      permissions: { read: ['task'], write: ['task'] },
    },
    { approve: true },
  )
  await person.installApp(
    {
      id: 'app:writer',
      name: 'Writer',
      version: '1.0.0',
      permissions: { read: ['task'], write: ['task'] },
    },
    { approve: true },
  )
  const tasks = frame('tasks')
  // The frame's WindowProxy stays the same object across its navigation, so it is mounted at once.
  bridge.mount('app:tasks', tasks.contentWindow as Window, appsOrigin)
  bridge.mount('app:writer', frame('writer').contentWindow as Window, appsOrigin)
  frame('stranger')
}

/** Calls the Core as the person and returns the answer, or the error code. */
async function call(method: Parameters<CoreClient['call']>[0], ...args: unknown[]) {
  try {
    return { ok: true, value: await person.call(method, ...args) }
  } catch (error) {
    return { ok: false, code: (error as { code?: string }).code ?? String(error) }
  }
}

;(window as unknown as { shell: unknown }).shell = { call, rejected, ready: start() }
