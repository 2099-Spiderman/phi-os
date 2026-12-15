/**
 * Day 3 stack checks. This one file runs unchanged in Node and in headless
 * Chromium, Firefox and WebKit, which is the Day 3 acceptance criterion
 * "the same core test suite runs in a headless browser and outside the browser".
 *
 * Each test proves a library or platform feature that the Day 2 design depends on.
 */
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { z } from 'zod'
import { detectRuntime, PHI_CORE_VERSION } from '../src/index.ts'
import { openMemoryDb } from './support/sqlite.ts'

describe('runtime', () => {
  it('knows which host it is in', () => {
    const runtime = detectRuntime()
    expect(['browser', 'node']).toContain(runtime)
    expect(PHI_CORE_VERSION).toMatch(/^\d+\.\d+\.\d+$/)
  })
})

describe('SQLite (graph store)', () => {
  it('opens a database, writes and reads rows', async () => {
    const db = await openMemoryDb()
    expect(db.engine).toBe(detectRuntime() === 'node' ? 'node:sqlite' : 'sqlite-wasm')
    db.exec('CREATE TABLE items (id TEXT PRIMARY KEY, type TEXT NOT NULL) STRICT')
    db.exec("INSERT INTO items VALUES ('i1', 'note'), ('i2', 'task')")
    expect(db.all('SELECT id FROM items WHERE type = ?', ['task'])).toEqual([{ id: 'i2' }])
    db.close()
  })

  it('has FTS5 full-text search with ranking', async () => {
    const db = await openMemoryDb()
    db.exec('CREATE VIRTUAL TABLE search USING fts5(title, body)')
    db.exec(`INSERT INTO search VALUES
      ('Meeting with Priya', 'Discuss the launch plan'),
      ('Groceries', 'milk, eggs'),
      ('Launch checklist', 'Priya to review the launch deck')`)
    const rows = db.all('SELECT title FROM search WHERE search MATCH ? ORDER BY rank', [
      'priya launch',
    ])
    expect(rows.map((r) => r.title).sort()).toEqual(['Launch checklist', 'Meeting with Priya'])
    db.close()
  })

  it('rolls back a failed transaction completely', async () => {
    const db = await openMemoryDb()
    db.exec('CREATE TABLE ops (seq INTEGER PRIMARY KEY, kind TEXT NOT NULL)')
    db.exec('BEGIN')
    db.exec("INSERT INTO ops (kind) VALUES ('create')")
    db.exec('ROLLBACK')
    expect(db.all('SELECT count(*) AS n FROM ops')).toEqual([{ n: 0 }])
    db.close()
  })
})

describe('Yjs (note text CRDT)', () => {
  it('merges two concurrent edits without losing either', () => {
    const a = new Y.Doc()
    const b = new Y.Doc()
    a.getText('body').insert(0, 'Hello')
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
    a.getText('body').insert(5, ' Priya')
    b.getText('body').insert(0, 'Note: ')
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b))
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
    expect(a.getText('body').toString()).toBe('Note: Hello Priya')
    expect(b.getText('body').toString()).toBe(a.getText('body').toString())
  })
})

describe('Zod (item props validation)', () => {
  it('accepts valid props and rejects invalid ones', () => {
    const TaskProps = z.object({
      title: z.string().min(1),
      done: z.boolean(),
      due: z.iso.date().optional(),
    })
    expect(TaskProps.safeParse({ title: 'Send deck', done: false }).success).toBe(true)
    expect(TaskProps.safeParse({ title: '', done: 'no' }).success).toBe(false)
  })
})

describe('platform features the core relies on', () => {
  it('has Web Crypto for ids and device identity', async () => {
    expect(crypto.randomUUID()).toMatch(/^[0-9a-f-]{36}$/)
    const key = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])
    const data = new TextEncoder().encode('phi')
    const sig = await crypto.subtle.sign('Ed25519', key.privateKey, data)
    expect(await crypto.subtle.verify('Ed25519', key.publicKey, sig, data)).toBe(true)
  })

  it('has BroadcastChannel for cross-tab events', () => {
    const channel = new BroadcastChannel('phi-test')
    expect(typeof channel.postMessage).toBe('function')
    channel.close()
  })
})
