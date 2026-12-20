/**
 * Key stores (Day 6): where the device's private key lives. A port, like
 * storage, so the same identity code runs in a browser, in Node, and on a
 * Phi device later.
 *
 * In browsers the key is a non-extractable CryptoKey kept in IndexedDB. A
 * CryptoKey can be stored there as it is (structured clone), and the key
 * bytes can never be read back out by script, only used to sign (Chrome for
 * Developers, "Client-side encryption with WebCrypto"; MDN, CryptoKey).
 * Node has no IndexedDB, so a Node host keeps the key in a file only its user
 * can read.
 */

export interface KeyStore {
  /** Whether private keys made for this store must be extractable (only a file store needs it). */
  readonly extractable: boolean
  load(name: string): Promise<CryptoKeyPair | undefined>
  save(name: string, pair: CryptoKeyPair): Promise<void>
}

/** Keeps keys in memory only. For tests, and for hosts that must not keep a key. */
export function memoryKeyStore(): KeyStore {
  const keys = new Map<string, CryptoKeyPair>()
  return {
    extractable: false,
    load: async (name) => keys.get(name),
    save: async (name, pair) => {
      keys.set(name, pair)
    },
  }
}

/** Keeps non-extractable keys in IndexedDB (browsers, including Workers). */
export function indexedDbKeyStore(database = 'phi-keys'): KeyStore {
  const open = () =>
    new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(database, 1)
      request.onupgradeneeded = () => request.result.createObjectStore('keys')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
  const run = async <T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>) => {
    const db = await open()
    try {
      return await new Promise<T>((resolve, reject) => {
        const tx = db.transaction('keys', mode)
        const request = fn(tx.objectStore('keys'))
        tx.oncomplete = () => resolve(request.result)
        tx.onerror = () => reject(tx.error)
        tx.onabort = () => reject(tx.error)
      })
    } finally {
      db.close()
    }
  }
  return {
    extractable: false,
    load: async (name) => (await run('readonly', (s) => s.get(name))) as CryptoKeyPair | undefined,
    save: async (name, pair) => {
      await run('readwrite', (s) => s.put(pair, name))
    },
  }
}

/**
 * Keeps keys in a JSON file readable only by the file's owner (mode 0600).
 * For Node and, later, a Phi device. The key must be extractable to be written.
 */
export function fileKeyStore(path: string): KeyStore {
  // Not static strings, so browser bundlers never try to resolve node modules.
  const fsName = 'node:fs/promises'
  const fs = () => import(/* @vite-ignore */ fsName) as Promise<typeof import('node:fs/promises')>
  type Saved = Record<string, { algorithm: string; privateKey: JsonWebKey; publicKey: JsonWebKey }>
  const read = async (): Promise<Saved> => {
    try {
      return JSON.parse(await (await fs()).readFile(path, 'utf8')) as Saved
    } catch (error) {
      if ((error as { code?: string }).code === 'ENOENT') return {}
      throw error
    }
  }
  return {
    extractable: true,
    load: async (name) => {
      const saved = (await read())[name]
      if (!saved) return undefined
      const algorithm = { name: saved.algorithm }
      return {
        privateKey: await crypto.subtle.importKey('jwk', saved.privateKey, algorithm, true, [
          'sign',
        ]),
        publicKey: await crypto.subtle.importKey('jwk', saved.publicKey, algorithm, true, [
          'verify',
        ]),
      }
    },
    save: async (name, pair) => {
      const all = await read()
      all[name] = {
        algorithm: pair.privateKey.algorithm.name,
        privateKey: await crypto.subtle.exportKey('jwk', pair.privateKey),
        publicKey: await crypto.subtle.exportKey('jwk', pair.publicKey),
      }
      const files = await fs()
      const temporary = `${path}.tmp`
      await files.writeFile(temporary, JSON.stringify(all), { mode: 0o600 })
      await files.rename(temporary, path)
    },
  }
}
