export const PHI_CORE_VERSION = '0.0.0'
export {
  Graph,
  GraphError,
  type GraphOptions,
  type Item,
  type ItemPatch,
  type Json,
  type Link,
  type LinkView,
  type NewItem,
  type Operation,
  type OperationKind,
  type SearchHit,
} from './graph/graph.ts'
export { migrate } from './graph/schema.ts'
export {
  type ItemProps,
  type ItemType,
  itemTypes,
  type LinkName,
  linkTypes,
} from './graph/types.ts'
export { decodeHlc, encodeHlc, HybridClock } from './hlc.ts'
export { uuidv7 } from './ids.ts'
export { detectRuntime, type Runtime } from './runtime.ts'
export {
  openNodeStorage,
  openStorage,
  openWasmStorage,
  type PersistenceStatus,
  persistenceStatus,
  type StoragePort,
} from './storage/index.ts'

import { Graph, type GraphOptions } from './graph/graph.ts'
import { openStorage } from './storage/index.ts'

/**
 * Opens the Phi graph with the right storage for this host: a file in Node,
 * OPFS in a Worker, memory on a page (or anywhere with `memory: true`).
 */
export async function openGraph(
  options: GraphOptions & { name?: string; memory?: boolean } = {},
): Promise<Graph> {
  const { name, memory, ...graphOptions } = options
  const storage = await openStorage({
    ...(name !== undefined && { name }),
    ...(memory !== undefined && { memory }),
  })
  return Graph.open(storage, graphOptions)
}
