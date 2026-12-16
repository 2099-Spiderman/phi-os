/**
 * Storage adapter for Node (and later any non-browser host): the built-in
 * `node:sqlite` module. sqlite-wasm does not support Node apps
 * (sqlite.org/wasm/doc/tip/npm.md), so outside the browser we use Node's own SQLite.
 */
import { makeTransaction, type Row, type SqlValue, type StoragePort } from './port.ts'

type NodeSqlite = typeof import('node:sqlite')
type Statement = ReturnType<InstanceType<NodeSqlite['DatabaseSync']>['prepare']>

/**
 * Opens a database file on disk, or an in-memory database when `path` is ':memory:'.
 * The file is created if it does not exist.
 */
export async function openNodeStorage(path: string): Promise<StoragePort> {
  // Not a static string, so browser bundlers never try to resolve node:sqlite.
  const specifier = 'node:sqlite'
  const sqlite = (await import(/* @vite-ignore */ specifier)) as NodeSqlite
  // Node 26 renamed DatabaseSync to Database (DEP0210); Node 24 only has DatabaseSync.
  const Database = (
    'Database' in sqlite ? sqlite.Database : sqlite.DatabaseSync
  ) as NodeSqlite['DatabaseSync']
  const db = new Database(path)
  const cache = new Map<string, Statement>()
  const prepare = (sql: string): Statement => {
    let stmt = cache.get(sql)
    if (!stmt) {
      stmt = db.prepare(sql)
      cache.set(sql, stmt)
    }
    return stmt
  }
  const exec = (sql: string) => db.exec(sql)
  return {
    engine: 'node:sqlite',
    location: path === ':memory:' ? 'memory' : 'file',
    exec,
    run: (sql, params = []) => Number(prepare(sql).run(...(params as SqlValue[])).changes),
    all: (sql, params = []) => prepare(sql).all(...(params as SqlValue[])) as Row[],
    transaction: makeTransaction(exec),
    close: () => {
      cache.clear()
      db.close()
    },
  }
}
