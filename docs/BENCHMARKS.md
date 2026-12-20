# Benchmarks

Day 4 check: 10,000 items and 30,000 links (seeded the same way every run). Each number is the
95th percentile of 50 runs. Source: `packages/core/test/bench.test.ts`; CI prints the same lines
(`[bench ...]`) on every push. Day 7 turns these into the baseline for Day 22.

| Measurement (target) | node:sqlite (Node 26) | sqlite-wasm (Chromium) |
|---|---|---|
| 2-word search, top 20 (under 200 ms) | 1.2 ms | 3.5 ms |
| Links of one typical item (under 20 ms) | 0.3 ms | 1.1 ms |
| Links of the most-linked item, 32 links (under 20 ms) | 0.1 ms | 1.2 ms |
| Seeding 10,000 items + 30,000 links in one batch | 2.8 s | 9.9 s |

Measured 16 Dec 2026 in a 4-core cloud container, not on a laptop.

First CI run (GitHub's ubuntu-latest runner, all three browsers): 2-word search p95 between 4.0 and 10.0 ms,
links of one item p95 between 1.0 and 3.2 ms, seeding 8.6 to 11.5 s. All far inside the targets.
From this commit on, each CI line names its browser.

## Day 5: event bus

Check: a write in one frame reaches a subscriber in another frame in under 100 ms (95th percentile
over 1,000 writes). Source: `packages/core/e2e/tabs.e2e.test.ts` (real frames, Core in a Worker on
OPFS, BroadcastChannel) and `packages/core/test/events.test.ts` (same process). CI prints
`[bench frames ...]` and `[bench events ...]` lines.

| Measurement (target) | Node 26 | Chromium |
|---|---|---|
| Frame to frame, write to event, p95 of 1,000 (under 100 ms) | n/a | 26.0 ms (p50 22.7 ms) |
| Same process, write to delivery, p95 of 1,000 (under 100 ms) | 17.5 ms | 17.0 ms (CI) |

Most of each number is the deliberate 16 ms coalescing window. Local numbers measured 17 Dec 2026
in a 4-core cloud container.

First CI run (GitHub's ubuntu-latest runner), frame to frame p95: Chromium 28.8 ms, Firefox
36.0 ms, WebKit 26.0 ms. Same process p95: Chromium 17.0 ms, Firefox 18.0 ms, WebKit 21.0 ms.

## Week 1 baseline (Day 7)

The numbers Day 22 is measured against. All from one green CI run of the same commit (4ee3260,
GitHub's ubuntu-latest runner, 20 Dec 2026), so every column ran on the same machine.

| Measurement (target) | Node 26 | Chromium | Firefox | WebKit |
|---|---|---|---|---|
| 2-word search, top 20, p95 (under 200 ms) | 0.96 ms | 2.5 ms | 2.0 ms | 1.0 ms |
| Links of one typical item, p95 (under 20 ms) | 0.27 ms | 2.7 ms | 2.0 ms | 1.0 ms |
| Links of the busiest item, 32 links, p95 (under 20 ms) | 0.29 ms | 0.6 ms | 2.0 ms | 1.0 ms |
| Seeding 10,000 items + 30,000 links | 2.8 s | 5.2 s | 6.4 s | 5.5 s |
| Same process, write to delivery, p95 (under 100 ms) | 16.9 ms | 17.2 ms | 18.0 ms | 21.0 ms |
| Frame to frame, write to event, p95 (under 100 ms) | n/a | 22.1 ms | 27.0 ms | 21.0 ms |
| App frame to app frame through the bridge, p95 (under 100 ms) | n/a | 20.4 ms | 28.0 ms | 22.0 ms |

Firefox and WebKit round their timers to whole milliseconds, which is why their small numbers are
0, 1 or 2.

**Noise on CI.** The latency checks run on GitHub's shared runners, and their slow tail moves from
run to run while the middle stays put. The same commit, run twice at once on two runners, gave a
frame-to-frame p95 in Firefox of 27 ms on one and 109 ms on the other; the median was 24 to 25 ms
on both. Running the browser test files one at a time (Day 7 fix) removed the worst case, where
several browsers competed for the runner's CPUs. See [WEEK-1-REVIEW.md](WEEK-1-REVIEW.md).
