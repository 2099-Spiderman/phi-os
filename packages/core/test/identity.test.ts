/**
 * Day 6: "Device identity created on first run". Runs in Node and in all
 * three browsers; the IndexedDB and file key stores are each tested where
 * they exist.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { Graph } from '../src/graph/graph.ts'
import { CoreClient } from '../src/host/client.ts'
import { CoreHost } from '../src/host/server.ts'
import { broadcastTransport } from '../src/host/transport.ts'
import {
  base64url,
  fromBase64url,
  loadDeviceIdentity,
  verifyDeviceSignature,
} from '../src/identity/device.ts'
import { fileKeyStore, indexedDbKeyStore, memoryKeyStore } from '../src/identity/keystore.ts'
import { detectRuntime } from '../src/runtime.ts'
import { openMemoryGraph, openMemoryStorage } from './support/storage.ts'

const cleanup: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn()
})

const isNode = detectRuntime() === 'node'

describe('device identity', () => {
  it('is made on first run and stays the same afterwards', async () => {
    const graph = await openMemoryGraph()
    cleanup.push(() => graph.close())
    const keys = memoryKeyStore()
    const first = await loadDeviceIdentity(graph, keys, { now: () => Date.UTC(2026, 11, 20) })
    expect(first.created).toBe(true)
    expect(first.deviceId).toBe(graph.deviceId)
    expect(first.algorithm).toBe('Ed25519')
    expect(fromBase64url(first.publicKey)).toHaveLength(32)
    expect(fromBase64url(first.keyId)).toHaveLength(32)
    expect(first.createdAt).toBe('2026-12-20T00:00:00.000Z')

    const second = await loadDeviceIdentity(graph, keys)
    expect(second.created).toBe(false)
    expect(second.info()).toEqual(first.info())
  })

  it('signs with a private key that cannot be read out, and anyone can verify', async () => {
    const graph = await openMemoryGraph()
    cleanup.push(() => graph.close())
    const keys = memoryKeyStore()
    const identity = await loadDeviceIdentity(graph, keys)
    const pair = await keys.load('device')
    expect(pair?.privateKey.extractable).toBe(false)
    await expect(crypto.subtle.exportKey('pkcs8', pair?.privateKey as CryptoKey)).rejects.toThrow()

    const message = new TextEncoder().encode('phi relay enrol 2026-12-20')
    const signature = await identity.sign(message)
    expect(signature).toHaveLength(64)
    expect(await verifyDeviceSignature(identity.publicKey, message, signature)).toBe(true)
    const tampered = new TextEncoder().encode('phi relay enrol 2026-12-21')
    expect(await verifyDeviceSignature(identity.publicKey, tampered, signature)).toBe(false)
    expect(JSON.stringify(identity.info())).not.toMatch(/private|"d"/)
  })

  it('makes a new key, keeping the device id, if the old key was lost', async () => {
    const graph = await openMemoryGraph()
    cleanup.push(() => graph.close())
    const before = await loadDeviceIdentity(graph, memoryKeyStore())
    const after = await loadDeviceIdentity(graph, memoryKeyStore()) // an empty store: the key is gone
    expect(after.created).toBe(true)
    expect(after.deviceId).toBe(before.deviceId)
    expect(after.publicKey).not.toBe(before.publicKey)
    expect(graph.storage.all("SELECT value FROM meta WHERE key = 'device_public_key'")).toEqual([
      { value: after.publicKey },
    ])
  })

  it('is served to the person by the Core host', async () => {
    const graph = await openMemoryGraph()
    const identity = await loadDeviceIdentity(graph, memoryKeyStore())
    const name = `phi-id-${Math.random()}`
    const ht = broadcastTransport(name)
    const ct = broadcastTransport(name)
    const host = new CoreHost(graph, ht, { identity: identity.info() })
    const client = new CoreClient(ct, { retryMs: 50 })
    cleanup.push(() => {
      client.close()
      host.close()
      ht.close()
      ct.close()
      graph.close()
    })
    expect(await client.identity()).toEqual(identity.info())
  })

  it('round-trips base64url', () => {
    const bytes = Uint8Array.from({ length: 256 }, (_, i) => i)
    expect(fromBase64url(base64url(bytes))).toEqual(bytes)
    expect(base64url(bytes)).not.toMatch(/[+/=]/)
  })

  it.runIf(isNode)('keeps the key in a file only its owner can read (Node)', async () => {
    const { mkdtempSync, rmSync, statSync } = await import('node:fs')
    const { join } = await import('node:path')
    const { tmpdir } = await import('node:os')
    const dir = mkdtempSync(join(tmpdir(), 'phi-keys-'))
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
    const path = join(dir, 'keys.json')
    const storage = await openMemoryStorage()
    const graph = Graph.open(storage)
    cleanup.push(() => graph.close())
    const first = await loadDeviceIdentity(graph, fileKeyStore(path))
    expect(statSync(path).mode & 0o777).toBe(0o600)
    const again = await loadDeviceIdentity(graph, fileKeyStore(path))
    expect(again.created).toBe(false)
    expect(again.publicKey).toBe(first.publicKey)
    const message = new TextEncoder().encode('x')
    expect(await verifyDeviceSignature(first.publicKey, message, await again.sign(message))).toBe(
      true,
    )
  })

  it.runIf(!isNode)(
    'keeps a non-extractable key in IndexedDB across loads (browsers)',
    async () => {
      const database = `phi-keys-test-${Math.random()}`
      cleanup.push(
        () =>
          new Promise<void>((resolve) => {
            const request = indexedDB.deleteDatabase(database)
            request.onsuccess = () => resolve()
            request.onerror = () => resolve()
          }),
      )
      const graph = await openMemoryGraph()
      cleanup.push(() => graph.close())
      const first = await loadDeviceIdentity(graph, indexedDbKeyStore(database))
      const again = await loadDeviceIdentity(graph, indexedDbKeyStore(database))
      expect(first.created).toBe(true)
      expect(again.created).toBe(false)
      expect(again.publicKey).toBe(first.publicKey)
      const stored = await indexedDbKeyStore(database).load('device')
      expect(stored?.privateKey.extractable).toBe(false)
    },
  )
})
