/**
 * Repository rules that keep the build reproducible. Runs in Node only.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = join(import.meta.dirname, '..', '..')
const read = (path: string) => JSON.parse(readFileSync(join(root, path), 'utf8'))
const manifests = [
  'package.json',
  ...['packages', 'apps'].flatMap((dir) =>
    readdirSync(join(root, dir), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `${dir}/${entry.name}/package.json`),
  ),
]

describe('package manifests', () => {
  it.each(manifests)('%s pins every dependency to an exact version', (path) => {
    const pkg = read(path)
    const deps = { ...pkg.dependencies, ...pkg.devDependencies }
    for (const [name, spec] of Object.entries(deps)) {
      const ok = spec === 'workspace:*' || /^\d+\.\d+\.\d+(-[\w.]+)?$/.test(String(spec))
      expect(ok, `${path}: ${name}@${spec} should be an exact version`).toBe(true)
    }
  })

  it('pins the package manager and Node versions in one place each', () => {
    const pkg = read('package.json')
    expect(pkg.packageManager).toMatch(/^pnpm@\d+\.\d+\.\d+$/)
    expect(pkg.engines.node).toBe('>=24')
    expect(readFileSync(join(root, '.nvmrc'), 'utf8').trim()).toBe('26')
  })
})
