/**
 * Day 4 performance check: 10,000 items with 30,000 links.
 *   - a 2-word search under 200 ms
 *   - a one-item links query under 20 ms
 * Measured as the 95th percentile of repeated runs, on node:sqlite and on
 * sqlite-wasm in each browser. Timings are printed so CI logs keep a record;
 * Day 7 turns them into the baseline for Day 22.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Graph, Item } from '../src/graph/graph.ts'
import type { ItemType, LinkName } from '../src/graph/types.ts'
import { expectedEngine, openMemoryGraph } from './support/storage.ts'

const ITEMS = 10_000
const LINKS = 30_000
const RUNS = 50

/** Small deterministic random generator (mulberry32), so every run seeds the same graph. */
function random(seed: number) {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const firstNames = [
  'Rahul',
  'Priya',
  'Meera',
  'Arjun',
  'Sara',
  'Leo',
  'Ana',
  'Kenji',
  'Omar',
  'Ivy',
]
const words = [
  'pricing',
  'launch',
  'deck',
  'contract',
  'budget',
  'review',
  'hiring',
  'roadmap',
  'invoice',
  'design',
  'demo',
  'sync',
  'offsite',
  'renewal',
  'security',
  'onboarding',
  'metrics',
  'support',
  'partner',
  'release',
]
const companies = ['Acme', 'Globex', 'Initech', 'Umbrella', 'Hooli', 'Vandelay', 'Stark', 'Wayne']

/** Which engine and browser produced a number, so CI logs can be read per browser. */
const host = (() => {
  if (expectedEngine === 'node:sqlite') return expectedEngine
  const ua = navigator.userAgent
  const browser = ua.includes('Firefox/')
    ? 'firefox'
    : ua.includes('Chrome/')
      ? 'chromium'
      : 'webkit'
  return `${expectedEngine} ${browser}`
})()

function percentile(samples: number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] as number
}

function time(fn: () => unknown): number {
  const start = performance.now()
  fn()
  return performance.now() - start
}

describe('10,000 items and 30,000 links', () => {
  let graph: Graph
  const byType: Record<string, Item[]> = {}
  let seedMs = 0

  beforeAll(async () => {
    graph = await openMemoryGraph()
    const rand = random(42)
    const pick = <T>(list: readonly T[]): T => list[Math.floor(rand() * list.length)] as T
    const phrase = (n: number) => Array.from({ length: n }, () => pick(words)).join(' ')
    const plan: [ItemType, number][] = [
      ['person', 1_000],
      ['note', 3_000],
      ['task', 3_000],
      ['event', 1_500],
      ['message', 1_500],
    ]
    seedMs = time(() =>
      graph.batch('seed', () => {
        for (const [type, count] of plan) {
          const list: Item[] = []
          byType[type] = list
          for (let i = 0; i < count; i++) {
            const company = pick(companies)
            const name = `${pick(firstNames)} ${i}`
            if (type === 'person') {
              list.push(graph.createItem({ type, title: name, props: { name, org: company } }))
            } else if (type === 'event') {
              list.push(
                graph.createItem({
                  type,
                  title: `${company} ${phrase(2)} call`,
                  props: { start: '2026-12-15T10:00:00Z', end: '2026-12-15T11:00:00Z' },
                }),
              )
            } else if (type === 'message') {
              list.push(
                graph.createItem({
                  type,
                  title: `Re: ${phrase(2)}`,
                  props: {
                    channel: 'email',
                    sent_at: '2026-12-14T09:00:00Z',
                    snippet: `${name} ${phrase(8)}`,
                  },
                }),
              )
            } else {
              list.push(graph.createItem({ type, title: `${pick(firstNames)} ${phrase(3)}` }))
            }
          }
        }
        // Links that follow the design's rules, picked at random.
        const shapes: [ItemType, LinkName, ItemType][] = [
          ['note', 'mentions', 'person'],
          ['task', 'created_from', 'note'],
          ['task', 'assigned_to', 'person'],
          ['event', 'attended_by', 'person'],
          ['note', 'notes_for', 'event'],
          ['task', 'scheduled_in', 'event'],
          ['message', 'sent_by', 'person'],
          ['note', 'about', 'person'],
        ]
        let made = 0
        while (made < LINKS) {
          const [fromType, name, toType] = pick(shapes)
          const from = pick(byType[fromType] as Item[])
          const to = pick(byType[toType] as Item[])
          try {
            graph.addLink(from.id, name, to.id)
            made++
          } catch {
            // The same link picked twice; pick again.
          }
        }
      }),
    )
  }, 300_000)

  afterAll(() => graph?.close())

  it('has the seeded size', () => {
    const count = (sql: string) => Number(graph.storage.all(sql)[0]?.n)
    expect(count('SELECT count(*) AS n FROM items')).toBe(ITEMS)
    expect(count('SELECT count(*) AS n FROM links')).toBe(LINKS)
    expect(count('SELECT count(*) AS n FROM operations')).toBe(ITEMS + LINKS)
  })

  it('answers a 2-word search in under 200 ms', () => {
    const queries = ['rahul pricing', 'acme launch', 'budget review', 'priya deck', 'stark renewal']
    for (const q of queries) expect(graph.search(q).length, q).toBeGreaterThan(0)
    const samples = Array.from({ length: RUNS }, (_, i) =>
      time(() => graph.search(queries[i % queries.length] as string)),
    )
    report('search, 2 words, top 20', samples)
    expect(percentile(samples, 95)).toBeLessThan(200)
  })

  it('lists one item’s links in under 20 ms', () => {
    const people = byType.person as Item[]
    // The most-linked person is the worst case for a context view.
    const busiest = graph.storage.all(
      'SELECT to_id AS id, count(*) AS n FROM links GROUP BY to_id ORDER BY n DESC LIMIT 1',
    )[0] as { id: string; n: number }
    expect(graph.linksOf(busiest.id).length).toBe(busiest.n)
    const samples = Array.from({ length: RUNS }, (_, i) =>
      time(() => graph.linksOf((people[(i * 37) % people.length] as Item).id)),
    )
    const worst = Array.from({ length: RUNS }, () => time(() => graph.linksOf(busiest.id)))
    report('links of one item (typical)', samples)
    report(`links of busiest item (${busiest.n} links)`, worst)
    expect(percentile(samples, 95)).toBeLessThan(20)
    expect(percentile(worst, 95)).toBeLessThan(20)
  })

  it('records how long seeding took', () => {
    console.info(`[bench ${host}] seed ${ITEMS} items + ${LINKS} links: ${seedMs.toFixed(0)} ms`)
    expect(seedMs).toBeGreaterThan(0)
  })
})

function report(label: string, samples: number[]) {
  console.info(
    `[bench ${host}] ${label}: median ${percentile(samples, 50).toFixed(2)} ms, p95 ${percentile(samples, 95).toFixed(2)} ms`,
  )
}
