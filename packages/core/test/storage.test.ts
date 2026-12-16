/**
 * The storage port contract. Runs against node:sqlite in Node and sqlite-wasm
 * in each browser, so both adapters are held to the same behaviour.
 */
import { describe, expect, it } from 'vitest'
import { detectRuntime } from '../src/runtime.ts'
import { openStorage, persistenceStatus } from '../src/storage/index.ts'
import { expectedEngine, openMemoryStorage } from './support/storage.ts'

const inNode = detectRuntime() === 'node'

describe('storage port', () => {
  it('runs statements, binds parameters and reports changes', async () => {
    const db = await openMemoryStorage()
    expect(db.engine).toBe(expectedEngine)
    expect(db.location).toBe('memory')
    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT, data BLOB) STRICT')
    expect(db.run('INSERT INTO t (name, data) VALUES (?, ?)', ['a', new Uint8Array([1, 2])])).toBe(
      1,
    )
    expect(db.run('INSERT INTO t (name) VALUES (?)', [null])).toBe(1)
    expect(db.run('UPDATE t SET name = ?', ['z'])).toBe(2)
    const rows = db.all('SELECT id, name, data FROM t ORDER BY id')
    expect(rows.map((r) => r.name)).toEqual(['z', 'z'])
    expect(Array.from(rows[0]?.data as Uint8Array)).toEqual([1, 2])
    expect(rows[1]?.data).toBeNull()
    // The same statement run twice reuses its prepared form and still binds fresh values.
    expect(db.all('SELECT ? AS v', [1])).toEqual([{ v: 1 }])
    expect(db.all('SELECT ? AS v', [2])).toEqual([{ v: 2 }])
    db.close()
  })

  it('commits a transaction and returns its result', async () => {
    const db = await openMemoryStorage()
    db.exec('CREATE TABLE t (v INTEGER) STRICT')
    const result = db.transaction(() => {
      db.run('INSERT INTO t VALUES (1)')
      return 'done'
    })
    expect(result).toBe('done')
    expect(db.all('SELECT count(*) AS n FROM t')).toEqual([{ n: 1 }])
    db.close()
  })

  it('rolls back everything when a transaction throws', async () => {
    const db = await openMemoryStorage()
    db.exec('CREATE TABLE t (v INTEGER) STRICT')
    expect(() =>
      db.transaction(() => {
        db.run('INSERT INTO t VALUES (1)')
        throw new Error('boom')
      }),
    ).toThrow('boom')
    expect(db.all('SELECT count(*) AS n FROM t')).toEqual([{ n: 0 }])
    // The connection is usable afterwards.
    db.transaction(() => db.run('INSERT INTO t VALUES (2)'))
    expect(db.all('SELECT v FROM t')).toEqual([{ v: 2 }])
    db.close()
  })

  it('rolls back only the inner part of a nested transaction', async () => {
    const db = await openMemoryStorage()
    db.exec('CREATE TABLE t (v INTEGER) STRICT')
    db.transaction(() => {
      db.run('INSERT INTO t VALUES (1)')
      expect(() =>
        db.transaction(() => {
          db.run('INSERT INTO t VALUES (2)')
          throw new Error('inner')
        }),
      ).toThrow('inner')
      db.transaction(() => db.run('INSERT INTO t VALUES (3)'))
    })
    expect(db.all('SELECT v FROM t ORDER BY v')).toEqual([{ v: 1 }, { v: 3 }])
    db.close()
  })

  it('reports persistence status', async () => {
    const db = await openMemoryStorage()
    const status = await persistenceStatus(db)
    expect(status.location).toBe('memory')
    expect(status.engine).toBe(expectedEngine)
    if (inNode) expect(status.persisted).toBe('not-applicable')
    else expect(typeof status.persisted).toBe('boolean')
    db.close()
  })

  it('opens memory storage on a page, because OPFS needs a Worker', async () => {
    const db = await openStorage({ memory: true })
    expect(db.location).toBe('memory')
    db.close()
  })
})

describe.runIf(inNode)('node:sqlite on disk', () => {
  it('keeps data after the database is closed and reopened', async () => {
    const { mkdtempSync, rmSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const dir = mkdtempSync(join(tmpdir(), 'phi-'))
    const path = join(dir, 'phi.db')
    try {
      const a = await openStorage({ name: path })
      expect(a.location).toBe('file')
      a.exec('CREATE TABLE t (v TEXT) STRICT')
      a.run('INSERT INTO t VALUES (?)', ['kept'])
      a.close()
      const b = await openStorage({ name: path })
      expect(b.all('SELECT v FROM t')).toEqual([{ v: 'kept' }])
      b.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
