/**
 * The storage port (Day 2 decision 7): the only thing that changes between a
 * browser, Node and a future Phi device. The graph talks to SQLite only through
 * this interface, so both engines run the exact same graph code and tests.
 */

/** Values SQLite can store. Booleans are written as 0/1 by the graph. */
export type SqlValue = string | number | bigint | Uint8Array | null

export type Row = Record<string, SqlValue>

export type StorageEngine = 'sqlite-wasm' | 'node:sqlite'

/** Where the database lives. `memory` is gone when closed; the others survive restarts. */
export type StorageLocation = 'memory' | 'opfs' | 'file'

export interface StoragePort {
  readonly engine: StorageEngine
  readonly location: StorageLocation
  /** Run one or more statements with no parameters and no result (schema, pragmas). */
  exec(sql: string): void
  /** Run one statement and return the number of rows it changed. */
  run(sql: string, params?: readonly SqlValue[]): number
  /** Run one query and return every row as a plain object. */
  all(sql: string, params?: readonly SqlValue[]): Row[]
  /**
   * Run `fn` inside one SQLite transaction. If `fn` throws, everything it wrote
   * is rolled back and the error is rethrown. Nested calls join the outer
   * transaction (a savepoint), so a failure inside rolls back only that part.
   */
  transaction<T>(fn: () => T): T
  close(): void
}

/** First row of a query, or undefined. */
export function first(
  port: StoragePort,
  sql: string,
  params?: readonly SqlValue[],
): Row | undefined {
  return port.all(sql, params)[0]
}

/**
 * Shared transaction logic for adapters. Uses SAVEPOINT for nesting, which is
 * plain SQL and behaves the same in both engines.
 */
export function makeTransaction(exec: (sql: string) => void): <T>(fn: () => T) => T {
  let depth = 0
  return <T>(fn: () => T): T => {
    const name = `phi_tx_${depth}`
    exec(depth === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${name}`)
    depth++
    try {
      const result = fn()
      depth--
      exec(depth === 0 ? 'COMMIT' : `RELEASE ${name}`)
      return result
    } catch (error) {
      depth--
      exec(depth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${name}; RELEASE ${name}`)
      throw error
    }
  }
}
