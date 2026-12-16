/**
 * Opens a fresh in-memory database with this host's real storage adapter:
 * node:sqlite under Node, sqlite-wasm in browsers. Every graph test uses this,
 * so the one suite runs against both adapters (Day 4 acceptance).
 */
import { Graph, type GraphOptions } from '../../src/graph/graph.ts'
import { detectRuntime } from '../../src/runtime.ts'
import { openNodeStorage } from '../../src/storage/node-sqlite.ts'
import type { StoragePort } from '../../src/storage/port.ts'
import { openWasmStorage } from '../../src/storage/sqlite-wasm.ts'

export const expectedEngine = detectRuntime() === 'node' ? 'node:sqlite' : 'sqlite-wasm'

export function openMemoryStorage(): Promise<StoragePort> {
  return detectRuntime() === 'node'
    ? openNodeStorage(':memory:')
    : openWasmStorage({ location: 'memory' })
}

export async function openMemoryGraph(options?: GraphOptions): Promise<Graph> {
  return Graph.open(await openMemoryStorage(), options)
}

/**
 * Wraps a port so that a chosen statement throws, simulating a crash part-way
 * through a write (power cut, tab killed, disk full).
 */
export function failingOn(port: StoragePort, matches: (sql: string) => boolean): StoragePort {
  const fail = (sql: string) => {
    if (matches(sql)) throw new Error(`Simulated crash on: ${sql.trim().slice(0, 40)}`)
  }
  return {
    ...port,
    engine: port.engine,
    location: port.location,
    run: (sql, params) => {
      fail(sql)
      return port.run(sql, params)
    },
    exec: (sql) => {
      fail(sql)
      port.exec(sql)
    },
    all: (sql, params) => port.all(sql, params),
    transaction: (fn) => port.transaction(fn),
    close: () => port.close(),
  }
}
