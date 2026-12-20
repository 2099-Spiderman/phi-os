import { playwright } from '@vitest/browser-playwright'
import { defineConfig } from 'vitest/config'

// One core suite, four hosts: Node plus headless Chromium, Firefox and WebKit.
// Day 7 requires all three browser engines, so CI runs all three from Day 3.
const coreTests = ['packages/core/test/**/*.test.ts']

// Local overrides, never needed in CI:
//   PHI_BROWSERS=chromium            run a subset of engines
//   PHI_CHROMIUM_PATH=/path/to/chrome use an already installed Chromium
const engines = (process.env.PHI_BROWSERS ?? 'chromium,firefox,webkit')
  .split(',')
  .map((name) => name.trim())
  .filter((name): name is 'chromium' | 'firefox' | 'webkit' =>
    ['chromium', 'firefox', 'webkit'].includes(name),
  )
const chromiumPath = process.env.PHI_CHROMIUM_PATH

// sqlite-wasm loads its .wasm file relative to itself, so Vite must not pre-bundle it
// (github.com/sqlite/sqlite-wasm README, "Usage with vite").
const sqliteWasm = { exclude: ['@sqlite.org/sqlite-wasm'] }

export default defineConfig({
  optimizeDeps: sqliteWasm,
  test: {
    coverage: {
      provider: 'v8',
      include: ['packages/core/src/**/*.ts'],
      reporter: ['text', 'html', 'json-summary'],
      // Day 7 gate: core coverage at 80% or more. Enforced from Day 3 so it never slips.
      thresholds: { lines: 80, functions: 80, branches: 80, statements: 80 },
    },
    projects: [
      {
        test: { name: 'core-node', include: coreTests, environment: 'node' },
      },
      {
        // The desktop shell's plain logic: window layout, approval wording (Day 8).
        test: { name: 'shell', include: ['packages/shell/test/**/*.test.ts'], environment: 'node' },
      },
      {
        test: { name: 'repo', include: ['tools/test/**/*.test.ts'], environment: 'node' },
      },
      {
        // Real browsers driven from Node with Playwright: restarts (Day 4), tabs and
        // frames (Day 5), apps on a second origin (Day 6).
        test: {
          name: 'core-e2e',
          include: ['packages/*/e2e/**/*.e2e.test.ts'],
          environment: 'node',
          testTimeout: 180_000,
          // One file at a time: each launches real browsers, and the latency checks (Days 5
          // and 7) measure wrongly when several browsers compete for a small CI runner's CPUs.
          fileParallelism: false,
        },
      },
      {
        optimizeDeps: sqliteWasm,
        test: {
          name: 'core-browser',
          include: coreTests,
          browser: {
            enabled: true,
            headless: true,
            provider: playwright(
              chromiumPath ? { launchOptions: { executablePath: chromiumPath } } : {},
            ),
            instances: engines.map((browser) => ({ browser })),
          },
        },
      },
    ],
  },
})
