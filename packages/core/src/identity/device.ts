/**
 * Device identity (Day 6): who this device is, made on first run.
 *
 * Phi is single-person and local-first, so an "account" in Week 1 is this
 * device's identity (Day 2 open question, default accepted): an Ed25519 key
 * pair. The private key never leaves the key store; the public key is written
 * into the graph's `meta` table next to the device id that already stamps
 * every operation's clock (Day 4). On Day 24 a device proves who it is to the
 * Phi Relay and to the person's other devices by signing with this key; the
 * optional relay account is designed in docs/ACCOUNTS.md.
 *
 * Ed25519 is in Web Crypto in Chrome 137+, Firefox 129+ and Safari 17+
 * (caniuse, "SubtleCrypto API: generateKey: Ed25519"), and in Node.
 * No password is created or stored.
 */
import type { Graph } from '../graph/graph.ts'
import { first } from '../storage/port.ts'
import type { KeyStore } from './keystore.ts'

const KEY_NAME = 'device'
const ALGORITHM = 'Ed25519'

/** The device identity as anyone may see it: no secret in here. */
export interface DeviceIdentityInfo {
  /** The id that ends every HLC timestamp this device writes (Day 4). */
  deviceId: string
  algorithm: typeof ALGORITHM
  /** The raw 32-byte public key, base64url. */
  publicKey: string
  /** SHA-256 of the raw public key, base64url: a short, stable name for the key. */
  keyId: string
  /** When this key was made. */
  createdAt: string
}

export interface DeviceIdentity extends DeviceIdentityInfo {
  /** True when this run made a new key (first run, or the old key was lost). */
  created: boolean
  /** Signs bytes with the device's private key. */
  sign(data: Uint8Array): Promise<Uint8Array>
  /** The shareable part only. */
  info(): DeviceIdentityInfo
}

/**
 * Loads this device's identity, making it on first run. If the key store has
 * lost the key (for example the person cleared site data but restored the
 * database from an export), a new key is made and recorded; the device id stays.
 */
export async function loadDeviceIdentity(
  graph: Graph,
  keys: KeyStore,
  options: { now?: () => number } = {},
): Promise<DeviceIdentity> {
  const now = options.now ?? Date.now
  let pair = await keys.load(KEY_NAME)
  let created = false
  if (!pair) {
    pair = (await crypto.subtle.generateKey({ name: ALGORITHM }, keys.extractable, [
      'sign',
      'verify',
    ])) as CryptoKeyPair
    await keys.save(KEY_NAME, pair)
    created = true
  }
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))
  const publicKey = base64url(raw)
  const keyId = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', raw)))

  const stored = meta(graph, 'device_public_key')
  let createdAt = meta(graph, 'device_key_created_at')
  if (stored !== publicKey || createdAt === undefined) {
    createdAt = new Date(now()).toISOString()
    graph.storage.transaction(() => {
      setMeta(graph, 'device_public_key', publicKey)
      setMeta(graph, 'device_key_created_at', createdAt as string)
    })
  }

  const privateKey = pair.privateKey
  const info: DeviceIdentityInfo = {
    deviceId: graph.deviceId,
    algorithm: ALGORITHM,
    publicKey,
    keyId,
    createdAt,
  }
  return {
    ...info,
    created,
    info: () => ({ ...info }),
    sign: async (data) =>
      new Uint8Array(
        await crypto.subtle.sign({ name: ALGORITHM }, privateKey, data as BufferSource),
      ),
  }
}

/** Checks a signature against a device's public key (base64url, as in `DeviceIdentityInfo`). */
export async function verifyDeviceSignature(
  publicKey: string,
  data: Uint8Array,
  signature: Uint8Array,
): Promise<boolean> {
  const key = await crypto.subtle.importKey(
    'raw',
    fromBase64url(publicKey) as BufferSource,
    { name: ALGORITHM },
    true,
    ['verify'],
  )
  return crypto.subtle.verify(
    { name: ALGORITHM },
    key,
    signature as BufferSource,
    data as BufferSource,
  )
}

function meta(graph: Graph, key: string): string | undefined {
  const value = first(graph.storage, 'SELECT value FROM meta WHERE key = ?', [key])?.value
  return typeof value === 'string' ? value : undefined
}

function setMeta(graph: Graph, key: string, value: string): void {
  graph.storage.run(
    'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
    [key, value],
  )
}

export function base64url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function fromBase64url(text: string): Uint8Array {
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(binary, (c) => c.charCodeAt(0))
}
