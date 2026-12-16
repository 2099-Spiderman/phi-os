// Test page: starts the Phi Core's storage in a Worker (where it will live from
// Day 5 on) and exposes the worker's answer as window.__phiResult.
const action = new URL(location.href).searchParams.get('action') ?? 'read'
const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
worker.onmessage = (event) => {
  ;(window as unknown as { __phiResult: unknown }).__phiResult = event.data
}
worker.onerror = (event) => {
  ;(window as unknown as { __phiResult: unknown }).__phiResult = { error: event.message }
}
worker.postMessage(action)
