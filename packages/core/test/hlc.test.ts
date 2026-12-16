import { describe, expect, it } from 'vitest'
import { decodeHlc, encodeHlc, HybridClock } from '../src/hlc.ts'
import { uuidv7 } from '../src/ids.ts'

describe('hybrid logical clock', () => {
  it('follows wall-clock time when it moves forward', () => {
    let t = 1_000
    const clock = new HybridClock('dev-a', () => t)
    expect(decodeHlc(clock.now())).toEqual({ wall: 1_000, counter: 0, device: 'dev-a' })
    t = 2_000
    expect(decodeHlc(clock.now())).toEqual({ wall: 2_000, counter: 0, device: 'dev-a' })
  })

  it('never goes backwards when the device clock does', () => {
    let t = 5_000
    const clock = new HybridClock('dev-a', () => t)
    const a = clock.now()
    t = 1_000 // clock set back
    const b = clock.now()
    const c = clock.now()
    expect(a < b && b < c).toBe(true)
    expect(decodeHlc(c)).toEqual({ wall: 5_000, counter: 2, device: 'dev-a' })
  })

  it('resumes after a restart from the last timestamp it issued', () => {
    const clock = new HybridClock(
      'dev-a',
      () => 10,
      encodeHlc({ wall: 99, counter: 7, device: 'x' }),
    )
    expect(decodeHlc(clock.now())).toEqual({ wall: 99, counter: 8, device: 'dev-a' })
  })

  it('orders a received event after the sender and after its own past', () => {
    const a = new HybridClock('dev-a', () => 1_000)
    const b = new HybridClock('dev-b', () => 900) // b's clock runs slow
    const sent = a.now()
    const received = b.receive(sent)
    expect(received > sent).toBe(true)
    expect(b.now() > received).toBe(true)
    // Same wall time on both sides: the counter moves past both.
    const c = new HybridClock('dev-c', () => 1_000)
    c.now()
    expect(decodeHlc(c.receive(encodeHlc({ wall: 1_000, counter: 5, device: 'z' }))).counter).toBe(
      6,
    )
    // Local physical time ahead of both: counter resets.
    let t = 1_000
    const d = new HybridClock('dev-d', () => t)
    d.now()
    t = 3_000
    expect(decodeHlc(d.receive(encodeHlc({ wall: 2_000, counter: 9, device: 'z' })))).toEqual({
      wall: 3_000,
      counter: 0,
      device: 'dev-d',
    })
    // Own wall time ahead of the remote and of physical time: counter ticks.
    expect(decodeHlc(d.receive(encodeHlc({ wall: 10, counter: 0, device: 'z' }))).counter).toBe(1)
  })

  it('borrows the next millisecond instead of overflowing the counter', () => {
    const clock = new HybridClock(
      'd',
      () => 0,
      encodeHlc({ wall: 50, counter: 0xffff, device: 'd' }),
    )
    expect(decodeHlc(clock.now())).toEqual({ wall: 51, counter: 0, device: 'd' })
  })

  it('sorts as plain strings in clock order', () => {
    const values = [
      encodeHlc({ wall: 2, counter: 0, device: 'a' }),
      encodeHlc({ wall: 1, counter: 300, device: 'b' }),
      encodeHlc({ wall: 1, counter: 2, device: 'z' }),
    ]
    expect([...values].sort()).toEqual([values[2], values[1], values[0]])
    expect(() => decodeHlc('nope')).toThrow('Not an HLC')
  })
})

describe('uuidv7', () => {
  it('is a valid version 7 UUID that sorts by creation time', () => {
    const a = uuidv7(1_700_000_000_000)
    const b = uuidv7(1_700_000_000_001)
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(a < b).toBe(true)
    expect(a.slice(0, 13)).toBe('018bcfe5-6800')
    expect(new Set(Array.from({ length: 1000 }, () => uuidv7())).size).toBe(1000)
  })
})
