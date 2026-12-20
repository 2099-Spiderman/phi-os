# Phi OS

One local data graph that every app shares. Built over 30 days, one careful step a day.

- Day 1: vision. Day 2: architecture. Day 3: stack, repo, tests, CI. Day 4: the shared data graph. Day 5: the event bus. Day 6: permissions and device identity. Day 7: [week 1 review](docs/WEEK-1-REVIEW.md). **Day 8: the desktop shell.**
- Stack and reasons: [docs/STACK.md](docs/STACK.md)
- Data graph: [docs/DATA-GRAPH.md](docs/DATA-GRAPH.md) · event bus: [docs/EVENT-BUS.md](docs/EVENT-BUS.md) · permissions: [docs/PERMISSIONS.md](docs/PERMISSIONS.md) · accounts: [docs/ACCOUNTS.md](docs/ACCOUNTS.md) · shell: [docs/SHELL.md](docs/SHELL.md) · export: [docs/EXPORT.md](docs/EXPORT.md) · speed: [docs/BENCHMARKS.md](docs/BENCHMARKS.md)

## Layout

| Folder | What lives there | Built on |
|---|---|---|
| `packages/core` | Phi Core: data graph, operation log, event bus, permissions, undo | Days 4-6 |
| `packages/sdk` | The only way apps talk to the core | Days 5-6 |
| `packages/shell` | The desktop that hosts apps: launcher, windows, dock, approval | Day 8 |
| `apps/` | First-party apps (Welcome now; Notes, Tasks, Calendar, Files in Week 2) | Day 8, Week 2 |
| `tools/` | Repository checks (exact versions, Node pins) | Day 3 |

## Try it

```sh
pnpm install
pnpm --filter @phi/app-welcome dev   # the Welcome app on http://localhost:5174
pnpm --filter @phi/shell dev         # the desktop on http://localhost:5173 (open this one)
```

## Run the checks

```sh
npm install -g pnpm@12.29.0   # Node 25+ no longer ships corepack
pnpm install
pnpm check               # lint, type check, all tests, build
pnpm test:node           # core tests in Node only
pnpm coverage            # Node tests with the 80% core coverage gate
pnpm exec playwright install chromium firefox webkit
pnpm test:browser        # the same core tests in three headless browsers
pnpm test:e2e            # real browsers: restarts, tabs and frames, apps on a second origin, the desktop
```

Local shortcuts: `PHI_BROWSERS=chromium` runs one engine; `PHI_CHROMIUM_PATH=/path/to/chrome` uses an installed Chromium.
