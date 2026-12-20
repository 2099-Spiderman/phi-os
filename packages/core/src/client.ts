/**
 * The client half of the Core, for code that only talks to a Core and never
 * hosts one: the SDK inside app frames, and later the shell's pages. It pulls
 * in no storage code, so an app's bundle never carries SQLite.
 */
export type { EventFilter, PhiEvent, Topic } from './events/events.ts'
export type { PhiExport } from './graph/export.ts'
export type { Item, ItemPatch, Json, Link, LinkView, NewItem, SearchHit } from './graph/graph.ts'
export type { ItemType, LinkName } from './graph/types.ts'
export {
  AppBridge,
  type FrameWindow,
  frameTransport,
  type IncomingMessage,
  type MountedFrame,
  type RejectReason,
} from './host/bridge.ts'
export { CoreClient, type CoreClientOptions, CoreError } from './host/client.ts'
export { broadcastTransport, type Transport } from './host/transport.ts'
export type { DeviceIdentityInfo } from './identity/device.ts'
export type { AppManifestInput, Grants } from './permissions/manifest.ts'
export type { Grant, PrincipalView } from './permissions/permissions.ts'
