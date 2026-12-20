export const PHI_CORE_VERSION = '0.0.0'
export { EventBus, type EventBusOptions, type EventHandler } from './events/bus.ts'
export {
  type EventFilter,
  eventsFromOperations,
  matches,
  type PhiEvent,
  type Topic,
  topics,
} from './events/events.ts'
export { type Rule, RuleRunner, type RuleRunnerOptions } from './events/rules.ts'
export { onePersonNamedIn, TODO_RULE_ID, todoLines, todoRule } from './events/todo-rule.ts'
export { EXPORT_FORMAT, EXPORT_VERSION, exportGraph, type PhiExport } from './graph/export.ts'
export {
  type CommitListener,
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
  type OperationWithContext,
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
export {
  AppBridge,
  type AppBridgeOptions,
  type FrameWindow,
  frameTransport,
  type IncomingMessage,
  type MountedFrame,
  type RejectReason,
} from './host/bridge.ts'
export { CoreClient, type CoreClientOptions, CoreError } from './host/client.ts'
export { LEADER_LOCK, type LeaderOptions, serveAsLeader } from './host/leader.ts'
export {
  type HelloAnswer,
  type Method,
  PROTOCOL_VERSION,
  trustedMethods,
  writeMethods,
} from './host/protocol.ts'
export { CoreHost, type CoreHostOptions } from './host/server.ts'
export { broadcastTransport, DEFAULT_CHANNEL, type Transport } from './host/transport.ts'
export {
  type DeviceIdentity,
  type DeviceIdentityInfo,
  loadDeviceIdentity,
  verifyDeviceSignature,
} from './identity/device.ts'
export {
  fileKeyStore,
  indexedDbKeyStore,
  type KeyStore,
  memoryKeyStore,
} from './identity/keystore.ts'
export { uuidv7 } from './ids.ts'
export { canSee, type EventPage, GraphAccess } from './permissions/access.ts'
export {
  APP_ID,
  type AppManifest,
  type AppManifestInput,
  type Grants,
  NO_GRANTS,
  parseManifest,
} from './permissions/manifest.ts'
export {
  type Access,
  type Grant,
  Permissions,
  type PrincipalView,
  TRUSTED_ACTOR,
} from './permissions/permissions.ts'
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
