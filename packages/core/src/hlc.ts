/**
 * Hybrid logical clock (Kulkarni, Demirbas et al., cse.buffalo.edu/~demirbas/publications/hlc.pdf).
 *
 * Every operation gets a timestamp that stays close to wall-clock time but never
 * goes backwards, even if the device clock does, and orders causally related
 * events correctly across devices (Day 24 sync). The device id breaks ties.
 *
 * Encoded as a fixed-width string `wall(12 hex)-counter(4 hex)-device`, so plain
 * string comparison in JavaScript and in SQLite gives the clock order.
 */
export interface HlcTimestamp {
  wall: number
  counter: number
  device: string
}

const MAX_COUNTER = 0xffff

export function encodeHlc(t: HlcTimestamp): string {
  return `${t.wall.toString(16).padStart(12, '0')}-${t.counter.toString(16).padStart(4, '0')}-${t.device}`
}

export function decodeHlc(value: string): HlcTimestamp {
  const match = /^([0-9a-f]{12})-([0-9a-f]{4})-(.+)$/.exec(value)
  if (!match) throw new Error(`Not an HLC timestamp: ${value}`)
  return {
    wall: Number.parseInt(match[1] as string, 16),
    counter: Number.parseInt(match[2] as string, 16),
    device: match[3] as string,
  }
}

export class HybridClock {
  private wall = 0
  private counter = 0

  constructor(
    readonly device: string,
    private readonly physicalNow: () => number = Date.now,
    /** The last timestamp this device issued, so a restart never goes backwards. */
    last?: string,
  ) {
    if (last) {
      const t = decodeHlc(last)
      this.wall = t.wall
      this.counter = t.counter
    }
  }

  /** Timestamp for a local event (an operation written on this device). */
  now(): string {
    const pt = this.physicalNow()
    if (pt > this.wall) {
      this.wall = pt
      this.counter = 0
    } else {
      this.tick()
    }
    return encodeHlc({ wall: this.wall, counter: this.counter, device: this.device })
  }

  /** Merge a timestamp received from another device, then return a new local one. */
  receive(remote: string): string {
    const r = decodeHlc(remote)
    const pt = this.physicalNow()
    const wall = Math.max(this.wall, r.wall, pt)
    if (wall === this.wall && wall === r.wall) this.counter = Math.max(this.counter, r.counter)
    else if (wall === r.wall) this.counter = r.counter
    else if (wall !== this.wall) this.counter = -1
    this.wall = wall
    this.tick()
    return encodeHlc({ wall: this.wall, counter: this.counter, device: this.device })
  }

  private tick(): void {
    if (this.counter >= MAX_COUNTER) {
      // 65,536 events in one millisecond: borrow the next millisecond instead of overflowing.
      this.wall++
      this.counter = 0
    } else {
      this.counter++
    }
  }
}
