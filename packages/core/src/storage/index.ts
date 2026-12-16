import { detectRuntime } from '../runtime.ts'
import { openNodeStorage } from './node-sqlite.ts'
import type { StoragePort } from './port.ts'
import { openWasmStorage } from './sqlite-wasm.ts'

export type { Row, SqlValue, StorageEngine, StorageLocation, StoragePort } from './port.ts'
export type { WasmStorageOptions } from './sqlite-wasm.ts'
export { openNodeStorage, openWasmStorage }

/**
 * Opens the right storage for this host. Node gets node:sqlite (a file, or memory);
 * a Worker gets sqlite-wasm on OPFS; a page gets sqlite-wasm in memory, because
 * OPFS persistence needs a Worker and the Core will run in one.
 */
export async function openStorage(
  options: { name?: string; memory?: boolean } = {},
): Promise<StoragePort> {
  const runtime = detectRuntime()
  if (runtime === 'node') {
    return openNodeStorage(options.memory ? ':memory:' : (options.name ?? 'phi.db'))
  }
  const persistent = runtime === 'worker' && !options.memory
  return openWasmStorage(
    persistent ? { location: 'opfs', name: options.name ?? 'phi.db' } : { location: 'memory' },
  )
}

export interface PersistenceStatus {
  /** Where the data lives. Only `opfs` and `file` survive a restart. */
  location: StoragePort['location']
  engine: StoragePort['engine']
  /**
   * Whether the browser promised not to evict this site's storage
   * (navigator.storage.persisted()). `not-applicable` outside browsers;
   * `unknown` where the API is missing.
   */
  persisted: boolean | 'unknown' | 'not-applicable'
}

/**
 * Reports how safe the data is. Safari may delete script-written data after 7 days
 * without interaction unless storage is persistent (MDN, Storage quotas and
 * eviction criteria), so the shell will warn when `persisted` is false.
 * With `request: true` it first asks the browser to make storage persistent.
 */
export async function persistenceStatus(
  port: StoragePort,
  request = false,
): Promise<PersistenceStatus> {
  const base = { location: port.location, engine: port.engine }
  if (port.engine === 'node:sqlite') return { ...base, persisted: 'not-applicable' }
  const storage = (globalThis.navigator as Navigator | undefined)?.storage
  if (!storage?.persisted) return { ...base, persisted: 'unknown' }
  if (request && storage.persist) {
    try {
      return { ...base, persisted: await storage.persist() }
    } catch {
      // persist() is not exposed in Workers in every browser; fall through to persisted().
    }
  }
  return { ...base, persisted: await storage.persisted() }
}
