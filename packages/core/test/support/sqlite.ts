/**
 * Opens an in-memory SQLite database with whichever engine the host provides.
 *
 * - Browser: the official @sqlite.org/sqlite-wasm build (the Day 2 storage choice).
 * - Node: the built-in node:sqlite module, because sqlite-wasm does not support
 *   Node apps (sqlite.org/wasm/doc/tip/npm.md).
 *
 * Day 3 uses this only to prove both engines work, including FTS5. The real
 * storage port and its two adapters are built on Day 4.
 */
import { detectRuntime } from '../../src/runtime.ts'

export interface TestDb {
  engine: 'sqlite-wasm' | 'node:sqlite'
  exec(sql: string): void
  all(sql: string, params?: unknown[]): Record<string, unknown>[]
  close(): void
}

export async function openMemoryDb(): Promise<TestDb> {
  if (detectRuntime() === 'node') {
    // Kept out of the browser bundle: the specifier is not a static string.
    const specifier = 'node:sqlite'
    const sqlite = (await import(/* @vite-ignore */ specifier)) as typeof import('node:sqlite')
    // Node 26 renamed DatabaseSync to Database (DEP0210); Node 24 only has DatabaseSync.
    const Database = (
      'Database' in sqlite ? sqlite.Database : sqlite.DatabaseSync
    ) as typeof sqlite.DatabaseSync
    const db = new Database(':memory:')
    return {
      engine: 'node:sqlite',
      exec: (sql) => db.exec(sql),
      all: (sql, params = []) =>
        db.prepare(sql).all(...(params as never[])) as Record<string, unknown>[],
      close: () => db.close(),
    }
  }
  const { default: sqlite3InitModule } = await import('@sqlite.org/sqlite-wasm')
  const sqlite3 = await sqlite3InitModule()
  const db = new sqlite3.oo1.DB(':memory:', 'c')
  return {
    engine: 'sqlite-wasm',
    exec: (sql) => {
      db.exec(sql)
    },
    all: (sql, params = []) =>
      db.exec({
        sql,
        bind: params as never,
        rowMode: 'object',
        returnValue: 'resultRows',
      }) as Record<string, unknown>[],
    close: () => db.close(),
  }
}
