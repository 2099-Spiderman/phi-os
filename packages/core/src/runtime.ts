/**
 * Which host the Phi Core is running in.
 *
 * The core is device-neutral (Day 2 decision 7): the same code runs in a browser
 * worker, in Node, and later on a Phi device. Only the storage and transport
 * ports change between hosts, and this is how the core picks them.
 */
export type Runtime = 'browser' | 'worker' | 'node' | 'unknown'

/** `host` defaults to the real global object; tests pass a fake one. */
export function detectRuntime(host: object = globalThis): Runtime {
  const g = host as Record<string, unknown>
  if (typeof g.window === 'object' && typeof g.document === 'object') return 'browser'
  if (typeof g.WorkerGlobalScope === 'function' && typeof g.importScripts === 'function') {
    return 'worker'
  }
  const proc = g.process as { versions?: { node?: string } } | undefined
  if (typeof proc?.versions?.node === 'string') return 'node'
  return 'unknown'
}
