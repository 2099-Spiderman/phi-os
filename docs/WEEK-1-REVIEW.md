# Week 1 review (Day 7)

Day 2 set the gate: Week 1 passes only if every check passes in automated tests, in Chrome, Safari
(WebKit) and Firefox, and outside the browser. This page is the evidence, check by check. "CI"
means GitHub Actions on pull request 3; "local" means a 4-core cloud container (Chromium only,
because Firefox and WebKit cannot be downloaded there).

## Results

Each line names the test that proves it. Every core test file runs four times: in Node, and in
headless Chromium, Firefox and WebKit. The `e2e` tests drive real browsers with Playwright.

| Day | Check (from the Day 2 design) | Test | Node | Chromium | Firefox | WebKit |
|---|---|---|---|---|---|---|
| 3 | Libraries chosen, one reason each | `docs/STACK.md` | n/a | n/a | n/a | n/a |
| 3 | core, shell, sdk, apps folders; CI runs lint, type check, tests on every push | `.github/workflows/ci.yml`, `tools/test/repo.test.ts` | pass | pass | pass | pass |
| 3 | The same core suite runs in a browser and outside it | `vitest.config.ts` projects `core-node`, `core-browser` | pass | pass | pass | pass |
| 4 | Create, read, update, soft-delete all six types; bad props rejected | `graph.test.ts` "items" | pass | pass | pass | pass |
| 4 | Named links, both ends list them, inverse labels | `graph.test.ts` "links" | pass | pass | pass | pass |
| 4 | One operation per write, same transaction; a crash mid-write leaves neither | `graph.test.ts` "operations" | pass | pass | pass | pass |
| 4 | Undo restores the exact state, on a 10-step batch | `graph.test.ts` "undo" | pass | pass | pass | pass |
| 4 | 10,000 items, 30,000 links: search under 200 ms, links under 20 ms | `bench.test.ts` | pass | pass | pass | pass |
| 4 | Data survives a full browser restart; persistence is reported | `restart.e2e.test.ts`, `storage.test.ts` | pass | pass | pass | pass |
| 5 | Frame to frame in under 100 ms (p95 of 1,000) | `tabs.e2e.test.ts` | n/a | pass | see note | see note |
| 5 | Events only after commit; a rolled-back write emits nothing | `events.test.ts` | pass | pass | pass | pass |
| 5 | Events for one item in order; 500-write burst coalesced, none dropped | `events.test.ts` | pass | pass | pass | pass |
| 5 | A second tab sees changes; leader hand-over loses nothing | `host.test.ts`, `tabs.e2e.test.ts` | pass | pass | pass | pass |
| 5 | The TODO rule makes a linked task from a note line | `rules.test.ts` | pass | pass | pass | pass |
| 6 | No read grant: error on read, no events for that type | `permissions.test.ts`, `apps.e2e.test.ts` | pass | pass | pass | pass |
| 6 | A message from an unregistered frame is rejected | `bridge.test.ts`, `apps.e2e.test.ts` | pass | pass | pass | pass |
| 6 | Revoking a grant applies on the next call | `permissions.test.ts`, `apps.e2e.test.ts` | pass | pass | pass | pass |
| 6 | Device identity made on first run; relay account designed | `identity.test.ts`, `apps.e2e.test.ts`, `docs/ACCOUNTS.md` | pass | pass | pass | pass |
| 6 | Permissions panel data comes from the Core | `permissions.test.ts` | pass | pass | pass | pass |
| 7 | Core coverage at 80% or more | `pnpm coverage` (CI gate) | 91.0% lines, 87.3% branches | | | |
| 7 | Benchmarks recorded as the Day 22 baseline | [BENCHMARKS.md](BENCHMARKS.md) | done | done | done | done |
| 7 | Design changes written back before Week 2 | Day 2 doc, "Changes from Week 1" | done | | | |

Test counts on the last local run: 187 Node tests passed (3 skipped: browser-only storage
cases), every core test passed in Chromium, and every end-to-end test passed in Chromium. CI ran
the full set in all three browsers.

**Note on the frame-to-frame check in Firefox and WebKit.** It passes on most CI runs with a lot
of room (p95 27 ms in Firefox, 21 ms in WebKit). On one run of commit 4ee3260 it failed: p95 109 ms
in Firefox and 113 ms in WebKit, while the median stayed at 19 to 25 ms. The same commit passed
on the other runner at the same moment. That points at the shared runner, not the code, but it is
an open item rather than a pass: the 100 ms bar stays as it is, and if it fails again the next
step is to record when the slow writes happen in the run, to tell a runner pause from a real stall.

## What the review found and fixed

1. **Speed checks measured each other (fixed).** The three end-to-end files ran at the same time,
   so up to nine browsers shared a small CI runner and the latency numbers went up (Chromium p95
   107.9 ms on one run). The `core-e2e` project now runs one file at a time
   (`fileParallelism: false` in `vitest.config.ts`). Local p95 went from noisy back to 22 to 24 ms.
2. **No way to take your data out (fixed).** Day 2's threat table promised a plain export in
   Week 1, and none existed. `exportGraph` now returns every item and link, deleted ones
   included, as one JSON document; only the person may call it. See [EXPORT.md](EXPORT.md).
3. **App frames lacked a test across the bridge for speed (added).** The Day 5 latency check went
   frame to frame without permissions. A new check sends 1,000 writes from one app frame to
   another through the bridge, with grants enforced: p95 20 to 28 ms on CI.
4. **An unhandled promise in the test app (fixed).** The e2e app now catches its `ready`
   promise so a refused connection is reported once, not as an unhandled rejection.

## Design changes written back

The Day 2 architecture doc has a "Changes from Week 1" section listing everything above that
differs from the design: protocol version 2 with per-actor events, the trusted `user` actor, the
bridge rewriting request ids, the export format, and running browser test files one at a time.

## Gate

Every Week 1 check passes in Node and in Chromium, and in Firefox and WebKit on CI, with the one
open item above. Week 2 starts only when the person approves this review.
