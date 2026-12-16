/**
 * UUIDv7 ids (RFC 9562): created on the device with no server, globally unique,
 * and they sort by creation time, which keeps SQLite's primary-key index compact.
 */
export function uuidv7(now: number = Date.now()): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  // 48-bit big-endian Unix time in milliseconds.
  let ms = now
  for (let i = 5; i >= 0; i--) {
    bytes[i] = ms % 256
    ms = Math.floor(ms / 256)
  }
  bytes[6] = 0x70 | ((bytes[6] as number) & 0x0f) // version 7
  bytes[8] = 0x80 | ((bytes[8] as number) & 0x3f) // RFC 9562 variant
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
