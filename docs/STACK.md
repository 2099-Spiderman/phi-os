# Phi OS stack (Day 3, 15 Dec 2026)

Every part of the Day 2 architecture, the library or tool chosen for it, the exact version, and why.
Versions are pinned exactly in `package.json` and the lockfile. Sources are listed at the end; each was opened on 14-15 Dec 2026.

| Part of the design | Choice | Version | Why |
|---|---|---|---|
| Language | TypeScript | 7.0.2 | One language for core, shell, SDK, apps and relay (Day 2 decision 7). 7.0 is the Go-based compiler, about 10x faster type checks [1]. |
| Runtime outside the browser | Node.js | 24 and 26 (LTS) | Both are current LTS lines [2]. CI tests both. `.nvmrc` says 26. |
| Package manager / monorepo | pnpm workspaces | 12.29.0 | Each package only sees the dependencies it declares, so the core cannot accidentally import shell code [3]. |
| Graph store, browser | `@sqlite.org/sqlite-wasm` | 3.55.0-build1 | Official SQLite build for the browser; OPFS persistence in a worker [4]. |
| Graph store, Node and future devices | `node:sqlite` (built into Node) | Node 24/26 | sqlite-wasm does not support Node apps [5]; Node ships SQLite itself (release candidate since 25.7) [6]. Both engines have FTS5, proven by tests. |
| Note text merging (CRDT) | Yjs | 13.6.33 | Day 2 choice for paragraphs two people edit at once. |
| Item props validation | Zod | 4.6.7 | One schema per item type gives both the runtime check and the TypeScript type. |
| Shell dev server and build | Vite | 8.4.2 | Rolldown-based, 10-30x faster builds than Vite 7's Rollup [7]. Serves the shell's security headers (Day 8: CSP and COOP; no COEP, because the opfs-sahpool storage needs no cross-origin isolation [5] and COEP would block app frames from their own origins). |
| Shell and app UI (Day 8) | Plain DOM and CSS, no framework | n/a | The shell is a dock, a launcher, windows and two dialogs. Building them by hand keeps the page free of inline code, so the strict CSP needs no exceptions, and adds no dependency to audit. Week 2 apps may choose a framework inside their own frame. |
| Tests and coverage | Vitest + browser mode (Playwright) + v8 coverage | 5.1.2 / Playwright 1.66.0 | One config runs the same files in Node and in real Chromium, Firefox and WebKit [8]. |
| Lint and format | Biome | 2.6.11 | typescript-eslint does not work with TypeScript 7 (no TS 7 API yet) [9][1]. Biome needs no TypeScript API and has type-aware rules such as `noFloatingPromises` [10]. |
| CI | GitHub Actions | checkout v6, pnpm/action-setup v6, setup-node v4 | Runs lint, type check, Node tests (Node 24 and 26), shell build, and browser tests on every push [11]. |
| Phi Relay hosting (needed Day 17) | Cloudflare Workers | decided, not built | Free plan: 100,000 requests a day [12]. Secrets are encrypted and hidden after they are set, so the Claude key never reaches a browser [13]. Same TypeScript as the core. |
| Crypto (ids, device identity) | Web Crypto (built in) | n/a | `randomUUID` and Ed25519 signing are tested in Node and all three browsers. |
| Cross-tab events | BroadcastChannel (built in) | n/a | Present in Node and all three browsers; tested. |

## Decisions worth knowing

1. **Two SQLite engines behind one port.** The browser uses sqlite-wasm; Node uses `node:sqlite`. The Day 2 storage port already allowed this. Day 4 writes both adapters and runs one shared test suite against them.
2. **Biome instead of ESLint.** Not a taste call: typescript-eslint requires TypeScript below 6.1 and its maintainers say nothing can be done until TypeScript 7 ships an API (expected in 7.1) [9][1]. Running two TypeScript versions side by side is possible but adds a moving part on Day 3. Revisit when TypeScript 7.1 ships.
3. **All three browser engines from Day 3, not Day 7.** Day 7 must pass on Chrome, Safari and Firefox. Catching a WebKit difference on Day 4 is cheaper than on Day 7.
4. **Coverage gate from Day 3.** Day 7 requires 80% core coverage. CI enforces that threshold on every push from today, so it can never quietly slip (`pnpm coverage`, Vitest's v8 provider).
5. **Architecture rules enforced by the linter.** The core cannot import the shell, SDK, apps, Vite or Vitest (it must stay device-neutral), and the shell and apps cannot import SQLite (only the core touches storage). These are Biome `noRestrictedImports` rules in `biome.json`, so breaking Day 2's design fails CI.
6. **No package younger than a day.** pnpm 12 refuses to install a package version published less than 24 hours ago (its `minimumReleaseAge` supply-chain check; observed on Day 3, when Vite 8.4.3 was 18 hours old and the install failed). We keep that protection on, so Vite is pinned to 8.4.2. A freshly hijacked release usually gets caught and pulled within hours; waiting a day avoids installing it.
7. **Exact versions only.** Every dependency is pinned to one exact version (no `^` ranges), and `tools/test/repo.test.ts` fails CI if one slips in. The same install on any machine, any day, gives the same code.
8. **Relay on Cloudflare Workers.** Chosen today, built on Day 17. Alternative considered: a Vercel function. Workers won on the free daily allowance and encrypted secrets that are hidden after being set.

## What Day 4 starts from

Day 4 builds the data graph. It can start immediately because:

- Both SQLite engines are installed and proven to run FTS5 search and transactions in Node and in browsers.
- Zod is ready for the six item-type schemas; Yjs for note bodies.
- The test runner already runs every core test in Node and three browsers, with an 80% coverage gate.
- Lint rules already stop the core from importing UI code and stop UI code from touching SQLite.

Day 4's first job: write the storage port interface and its two adapters (`sqlite-wasm` with OPFS in a worker, `node:sqlite` on disk), then run one shared test suite against both.

## What Day 3 does not do

No data graph, event bus, SDK protocol or shell design. Those are Days 4, 5, 6 and 8.
The tests only prove the chosen stack works in every host.

## Sources

1. Announcing TypeScript 7.0, Microsoft, 8 Jul 2026. https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/
2. Node.js releases. https://nodejs.org/about/releases/
3. pnpm workspaces. https://pnpm.io/workspaces
4. sqlite-wasm README. https://github.com/sqlite/sqlite-wasm/
5. SQLite Wasm npm notes, sqlite.org. https://sqlite.org/wasm/doc/tip/npm.md
6. Node.js `node:sqlite` docs. https://nodejs.org/dist/latest/docs/api/sqlite.html
7. Announcing Vite 8, 12 Mar 2026. https://vite.dev/blog/announcing-vite8
8. Vitest browser mode guide. https://vitest.dev/guide/browser/
9. typescript-eslint issue 12518, TypeScript 7 compatibility. https://github.com/typescript-eslint/typescript-eslint/issues/12518
10. Biome v2, 17 Jun 2025. https://biomejs.dev/blog/biome-v2/
11. pnpm/action-setup. https://github.com/pnpm/action-setup
12. Cloudflare Workers pricing. https://developers.cloudflare.com/workers/platform/pricing/
13. Cloudflare Workers secrets. https://developers.cloudflare.com/workers/configuration/secrets
