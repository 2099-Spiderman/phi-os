/**
 * Permissions (Day 6): who may read and write what in the graph.
 *
 * A principal is an app (granted from its manifest, once the person approves
 * it) or a Core rule (granted what it declares in code, shown in the same
 * panel). The person themself acts as `user` and may do everything.
 *
 * Every check reads the `grants` table, which the Core alone writes. There is
 * no cache, so revoking a grant takes effect on the very next call (Day 6
 * acceptance). Anything without a principal, such as `assistant` or
 * `conn:gmail` before Days 17 and 18 build them, has no grants at all:
 * the default is deny.
 */
import { GraphError } from '../graph/graph.ts'
import type { ItemType, LinkName } from '../graph/types.ts'
import { first, type StoragePort } from '../storage/port.ts'
import { type AppManifest, type Grants, NO_GRANTS, parseGrants, parseManifest } from './manifest.ts'

/** The person using Phi. The shell and Phi's own tabs act as `user`; nothing else does. */
export const TRUSTED_ACTOR = 'user'

export type Access = 'read' | 'write' | 'link'

/** One grant, as the permissions panel shows it and as revoke takes it. */
export interface Grant {
  access: Access
  /** An item type for read and write, a link name for link. */
  target: string
}

/** What the permissions panel shows for one app or rule. */
export interface PrincipalView {
  id: string
  kind: 'app' | 'rule'
  name: string
  /** What the manifest (or rule) asks for. */
  requested: Grants
  /** What it may do right now. */
  granted: Grants
  /** Asked for but not granted: never approved yet, or revoked by the person. */
  missing: Grants
  /** True when it was installed or asked for more and the person has not said yes yet. */
  awaitingApproval: boolean
  /** The app's manifest; null for rules. */
  manifest: AppManifest | null
  installedAt: string
  updatedAt: string
}

export interface PermissionsOptions {
  /** Clock for the installed and granted times. Tests pass a fake one. */
  now?: () => number
}

export class Permissions {
  private readonly now: () => number

  constructor(
    private readonly storage: StoragePort,
    options: PermissionsOptions = {},
  ) {
    this.now = options.now ?? Date.now
  }

  /** True only for the person (`user`). */
  isTrusted(actor: string): boolean {
    return actor === TRUSTED_ACTOR
  }

  /** Everything `actor` may do now, or `all` for the person. */
  grantsOf(actor: string): Grants | 'all' {
    if (this.isTrusted(actor)) return 'all'
    const rows = this.storage.all('SELECT access, target FROM grants WHERE principal = ?', [actor])
    return toGrants(
      rows.map((row) => ({ access: row.access as Access, target: String(row.target) })),
    )
  }

  canRead(actor: string, type: ItemType): boolean {
    return this.has(actor, 'read', type)
  }

  canWrite(actor: string, type: ItemType): boolean {
    return this.has(actor, 'write', type)
  }

  canLink(actor: string, name: LinkName): boolean {
    return this.has(actor, 'link', name)
  }

  private has(actor: string, access: Access, target: string): boolean {
    if (this.isTrusted(actor)) return true
    return (
      first(
        this.storage,
        'SELECT 1 AS ok FROM grants WHERE principal = ? AND access = ? AND target = ?',
        [actor, access, target],
      ) !== undefined
    )
  }

  // ---------------------------------------------------------------- apps

  /**
   * Installs an app, or updates its manifest. A new app gets nothing until the
   * person approves it. An update keeps only grants the new manifest still
   * asks for (dropped ones go at once); anything new waits for approval
   * (Day 2: "Manifest update, re-approved"). `approve: true` is the person
   * saying yes in the same step, as the shell does for Phi's own apps.
   */
  installApp(input: unknown, options: { approve?: boolean } = {}): PrincipalView {
    const manifest = parseManifest(input)
    const at = this.timestamp()
    this.storage.transaction(() => {
      const existing = this.row(manifest.id)
      if (existing && existing.kind !== 'app') {
        throw new GraphError('invalid_manifest', `${manifest.id} is already used by a rule`)
      }
      if (!existing) {
        this.storage.run(
          `INSERT INTO principals (id, kind, name, requested, manifest, awaiting_approval, installed_at, updated_at)
           VALUES (?, 'app', ?, ?, ?, 1, ?, ?)`,
          [
            manifest.id,
            manifest.name,
            JSON.stringify(manifest.permissions),
            JSON.stringify(manifest),
            at,
            at,
          ],
        )
      } else {
        this.keepOnly(manifest.id, manifest.permissions)
        const granted = this.grantsOf(manifest.id) as Grants
        const asksForMore = !covers(granted, manifest.permissions)
        this.storage.run(
          `UPDATE principals SET name = ?, requested = ?, manifest = ?, updated_at = ?,
             awaiting_approval = CASE WHEN ? THEN 1 ELSE awaiting_approval END
           WHERE id = ?`,
          [
            manifest.name,
            JSON.stringify(manifest.permissions),
            JSON.stringify(manifest),
            at,
            asksForMore ? 1 : 0,
            manifest.id,
          ],
        )
      }
      if (options.approve) this.approve(manifest.id)
    })
    return this.mustView(manifest.id)
  }

  /** The person says yes: the app gets everything its manifest asks for. */
  approve(id: string): PrincipalView {
    this.storage.transaction(() => {
      const principal = this.mustRow(id)
      this.grantAll(id, principal.requested)
      this.storage.run('UPDATE principals SET awaiting_approval = 0, updated_at = ? WHERE id = ?', [
        this.timestamp(),
        id,
      ])
    })
    return this.mustView(id)
  }

  /**
   * Takes away one grant, or every grant when `grant` is left out. The app
   * stays installed; its next call already fails.
   */
  revoke(id: string, grant?: Grant): PrincipalView {
    this.storage.transaction(() => {
      this.mustRow(id)
      if (grant) {
        this.storage.run('DELETE FROM grants WHERE principal = ? AND access = ? AND target = ?', [
          id,
          grant.access,
          grant.target,
        ])
      } else {
        this.storage.run('DELETE FROM grants WHERE principal = ?', [id])
      }
      this.storage.run('UPDATE principals SET updated_at = ? WHERE id = ?', [this.timestamp(), id])
    })
    return this.mustView(id)
  }

  /** Removes an app and all its grants. Items it made stay; they belong to the person. */
  uninstall(id: string): void {
    this.storage.transaction(() => {
      const principal = this.mustRow(id)
      if (principal.kind !== 'app') throw new GraphError('invalid_manifest', `${id} is not an app`)
      this.storage.run('DELETE FROM grants WHERE principal = ?', [id])
      this.storage.run('DELETE FROM principals WHERE id = ?', [id])
    })
  }

  // ---------------------------------------------------------------- rules

  /**
   * Registers a Core rule with the grants it declares. Rules ship inside the
   * Core, so their grants need no approval, but they are listed in the panel
   * and the person can revoke them. A revocation is kept across restarts until
   * the rule's declared grants change (a new Phi version), which re-grants.
   */
  registerRule(ruleId: string, name: string, declared: unknown): PrincipalView {
    const grants = parseGrants(declared)
    const id = `rule:${ruleId}`
    const at = this.timestamp()
    this.storage.transaction(() => {
      const existing = this.row(id)
      if (existing && JSON.stringify(existing.requested) === JSON.stringify(grants)) return
      if (existing) {
        this.storage.run('DELETE FROM grants WHERE principal = ?', [id])
        this.storage.run(
          'UPDATE principals SET name = ?, requested = ?, updated_at = ? WHERE id = ?',
          [name, JSON.stringify(grants), at, id],
        )
      } else {
        this.storage.run(
          `INSERT INTO principals (id, kind, name, requested, manifest, awaiting_approval, installed_at, updated_at)
           VALUES (?, 'rule', ?, ?, NULL, 0, ?, ?)`,
          [id, name, JSON.stringify(grants), at, at],
        )
      }
      this.grantAll(id, grants)
    })
    return this.mustView(id)
  }

  // ---------------------------------------------------------------- panel

  /** Every app and rule with what it asks for and what it has: the permissions panel's data. */
  list(): PrincipalView[] {
    return this.storage
      .all('SELECT id FROM principals ORDER BY kind, id')
      .map((row) => this.mustView(String(row.id)))
  }

  view(id: string): PrincipalView | undefined {
    const principal = this.row(id)
    if (!principal) return undefined
    const granted = this.grantsOf(id) as Grants
    return {
      id,
      kind: principal.kind,
      name: principal.name,
      requested: principal.requested,
      granted,
      missing: subtract(principal.requested, granted),
      awaitingApproval: principal.awaitingApproval,
      manifest: principal.manifest,
      installedAt: principal.installedAt,
      updatedAt: principal.updatedAt,
    }
  }

  // ---------------------------------------------------------------- helpers

  private mustView(id: string): PrincipalView {
    const view = this.view(id)
    if (!view) throw new GraphError('not_found', `No app or rule ${id}`)
    return view
  }

  private row(id: string) {
    const row = first(this.storage, 'SELECT * FROM principals WHERE id = ?', [id])
    if (!row) return undefined
    return {
      kind: row.kind as 'app' | 'rule',
      name: String(row.name),
      requested: parseGrants(JSON.parse(String(row.requested))),
      manifest: row.manifest === null ? null : (JSON.parse(String(row.manifest)) as AppManifest),
      awaitingApproval: Number(row.awaiting_approval) === 1,
      installedAt: String(row.installed_at),
      updatedAt: String(row.updated_at),
    }
  }

  private mustRow(id: string) {
    const row = this.row(id)
    if (!row) throw new GraphError('not_found', `No app or rule ${id}`)
    return row
  }

  private grantAll(id: string, grants: Grants): void {
    const at = this.timestamp()
    for (const grant of fromGrants(grants)) {
      this.storage.run(
        'INSERT OR IGNORE INTO grants (principal, access, target, granted_at) VALUES (?, ?, ?, ?)',
        [id, grant.access, grant.target, at],
      )
    }
  }

  /** Drops every grant that `allowed` does not include. */
  private keepOnly(id: string, allowed: Grants): void {
    const current = this.grantsOf(id) as Grants
    for (const grant of fromGrants(subtract(current, allowed))) {
      this.storage.run('DELETE FROM grants WHERE principal = ? AND access = ? AND target = ?', [
        id,
        grant.access,
        grant.target,
      ])
    }
  }

  private timestamp(): string {
    return new Date(this.now()).toISOString()
  }
}

// ---------------------------------------------------------------- grant sets

export function fromGrants(grants: Grants): Grant[] {
  return [
    ...grants.read.map((target) => ({ access: 'read' as const, target })),
    ...grants.write.map((target) => ({ access: 'write' as const, target })),
    ...grants.links.map((target) => ({ access: 'link' as const, target })),
  ]
}

export function toGrants(list: readonly Grant[]): Grants {
  const grants: Grants = { read: [], write: [], links: [] }
  for (const { access, target } of list) {
    if (access === 'read') grants.read.push(target as ItemType)
    else if (access === 'write') grants.write.push(target as ItemType)
    else grants.links.push(target as LinkName)
  }
  grants.read.sort()
  grants.write.sort()
  grants.links.sort()
  return grants
}

/** Grants in `a` that are not in `b`. */
export function subtract(a: Grants, b: Grants): Grants {
  const minus = <T>(x: T[], y: T[]) => x.filter((v) => !y.includes(v))
  return {
    read: minus(a.read, b.read),
    write: minus(a.write, b.write),
    links: minus(a.links, b.links),
  }
}

/** True when `have` includes everything in `want`. */
export function covers(have: Grants, want: Grants): boolean {
  const left = subtract(want, have)
  return left.read.length === 0 && left.write.length === 0 && left.links.length === 0
}

export type { Grants }
export { NO_GRANTS }
