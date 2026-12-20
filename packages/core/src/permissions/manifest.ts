/**
 * App manifests (Day 6): what an app says it needs before it may touch the
 * graph (Day 2 design, "The manifest").
 *
 * Week 1 grants are by item type, as the Day 2 permissions model fixes:
 *   - `read`: item types the app may see (get, list, search, links, events)
 *   - `write`: item types the app may create, change and delete
 *   - `links`: link names the app may add or remove
 *
 * `provides.actions` and `provides.views` from the Day 2 manifest join when
 * cross-app actions are built (Day 16). The schema is strict, so a typo such as
 * `permision` is an error instead of a silently missing grant.
 */
import { z } from 'zod'
import { GraphError } from '../graph/graph.ts'
import { type ItemType, itemTypes, type LinkName, linkTypes } from '../graph/types.ts'

const itemType = z.enum(Object.keys(itemTypes) as [ItemType, ...ItemType[]])
const linkName = z.enum(Object.keys(linkTypes) as [LinkName, ...LinkName[]])

/** Sorted, without repeats, so two manifests that mean the same thing compare equal. */
function unique<T extends string>(values: readonly T[]): T[] {
  return [...new Set(values)].sort()
}

export const grantsSchema = z.strictObject({
  read: z.array(itemType).default([]).transform(unique),
  write: z.array(itemType).default([]).transform(unique),
  links: z.array(linkName).default([]).transform(unique),
})

/** A set of grants by item type and link name. */
export interface Grants {
  read: ItemType[]
  write: ItemType[]
  links: LinkName[]
}

export const NO_GRANTS: Grants = Object.freeze({ read: [], write: [], links: [] }) as Grants

/** `app:` then lower-case letters, digits and dashes, like `app:notes` or `app:quick-capture`. */
export const APP_ID = /^app:[a-z][a-z0-9-]{0,62}$/

export const manifestSchema = z.strictObject({
  id: z.string().regex(APP_ID, 'must look like app:notes (lower-case letters, digits, dashes)'),
  name: z.string().trim().min(1).max(80),
  version: z.string().regex(/^\d+\.\d+\.\d+$/, 'must be a version like 1.0.0'),
  permissions: grantsSchema.default({ read: [], write: [], links: [] }),
})

export type AppManifest = z.output<typeof manifestSchema>
export type AppManifestInput = z.input<typeof manifestSchema>

/** Checks a manifest and returns it in normal form, or throws `invalid_manifest`. */
export function parseManifest(input: unknown): AppManifest {
  const result = manifestSchema.safeParse(input)
  if (!result.success) {
    throw new GraphError(
      'invalid_manifest',
      `Invalid app manifest: ${result.error.issues
        .map((i) => `${i.path.join('.') || '(manifest)'} ${i.message}`)
        .join('; ')}`,
      result.error.issues,
    )
  }
  return result.data
}

/** Checks a set of grants (rules declare theirs in code). */
export function parseGrants(input: unknown): Grants {
  const result = grantsSchema.safeParse(input)
  if (!result.success) {
    throw new GraphError(
      'invalid_manifest',
      `Invalid grants: ${result.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`,
      result.error.issues,
    )
  }
  return result.data
}
