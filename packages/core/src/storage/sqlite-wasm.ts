/**
 * Storage adapter for browsers: the official @sqlite.org/sqlite-wasm build.
 *
 * - `memory`: an in-memory database (tests, and pages that do not need to keep data).
 * - `opfs`: a database saved in the Origin Private File System with the
 *   `opfs-sahpool` VFS, which only runs inside a Worker. sqlite.org calls it the
 *   fastest OPFS option; it needs no special server headers
 *   (sqlite.org/wasm/doc/trunk/persistence.md). The Phi Core runs in a Worker.
 */
import { makeTransaction, type Row, type SqlValue, type StoragePort } from './port.ts'

export interface WasmStorageOptions {
  location: 'memory' | 'opfs'
  /** Database file name inside the OPFS pool. Ignored for memory. */
  name?: string
}

type Sqlite3 = Awaited<ReturnType<typeof import('@sqlite.org/sqlite-wasm').default>>
type Db = InstanceType<Sqlite3['oo1']['DB']>
type Stmt = ReturnType<Db['prepare']>
type PoolUtil = Awaited<ReturnType<Sqlite3['installOpfsSAHPoolVfs']>>

let sqlite3: Promise<Sqlite3> | undefined
let pool: Promise<PoolUtil> | undefined

function loadSqlite(): Promise<Sqlite3> {
  sqlite3 ??= import('@sqlite.org/sqlite-wasm').then(({ default: init }) => init())
  return sqlite3
}

export async function openWasmStorage(options: WasmStorageOptions): Promise<StoragePort> {
  const s = await loadSqlite()
  let db: Db
  if (options.location === 'opfs') {
    // While another Worker (a closing leader tab) still holds the pool's files,
    // installing fails; forget the failure so a retry can succeed (Day 5).
    pool ??= s.installOpfsSAHPoolVfs({ name: 'phi-sahpool' }).catch((error: unknown) => {
      pool = undefined
      throw error
    })
    const util = await pool
    db = new util.OpfsSAHPoolDb(`/${options.name ?? 'phi.db'}`)
  } else {
    db = new s.oo1.DB(':memory:', 'c')
  }
  const cache = new Map<string, Stmt>()
  const prepare = (sql: string): Stmt => {
    let stmt = cache.get(sql)
    if (!stmt) {
      stmt = db.prepare(sql)
      cache.set(sql, stmt)
    }
    return stmt
  }
  const exec = (sql: string) => {
    db.exec(sql)
  }
  return {
    engine: 'sqlite-wasm',
    location: options.location,
    exec,
    run: (sql, params = []) => {
      const stmt = prepare(sql)
      try {
        if (params.length > 0) stmt.bind(params as SqlValue[])
        stmt.step()
      } finally {
        stmt.reset(true)
      }
      return db.changes() as number
    },
    all: (sql, params = []) => {
      const stmt = prepare(sql)
      const rows: Row[] = []
      try {
        if (params.length > 0) stmt.bind(params as SqlValue[])
        while (stmt.step()) rows.push(stmt.get({}) as Row)
      } finally {
        stmt.reset(true)
      }
      return rows
    },
    transaction: makeTransaction(exec),
    close: () => {
      for (const stmt of cache.values()) stmt.finalize()
      cache.clear()
      db.close()
    },
  }
}
