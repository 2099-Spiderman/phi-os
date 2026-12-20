# Phi permissions and device identity (Day 6, 20 Dec 2026)

Day 6 makes the Core check every read, write and event against grants, gives apps a safe way in
from their sandboxed frames, and gives the device an identity. It follows the Day 2 architecture;
differences are listed at the end.

## Pieces

| File | What it does |
|---|---|
| `src/permissions/manifest.ts` | The app manifest and its grants (read types, write types, link names), checked with Zod. |
| `src/permissions/permissions.ts` | `Permissions`: installs, approves, revokes and lists grants. Stored in the `principals` and `grants` tables. |
| `src/permissions/access.ts` | `GraphAccess`: the graph's calls for one actor, each checked first. The only place grants are enforced. |
| `src/host/bridge.ts` | `AppBridge`: runs in the shell, takes `postMessage` from mounted app frames only, and stamps each request with the app's id. |
| `src/identity/device.ts` | `loadDeviceIdentity`: the device's Ed25519 key, made on first run. |
| `src/identity/keystore.ts` | Where the private key lives: IndexedDB (browsers, non-extractable), a 0600 file (Node), or memory (tests). |
| `src/client.ts` | `@phi/core/client`: the client half only, so app bundles never carry SQLite. |
| `packages/sdk` | `connect()`: what an app calls. `items`, `links`, `events`, `search`, `permissions.mine()`. |

## Who may do what

| Actor | Gets | How it changes |
|---|---|---|
| `user` (the person, the shell, Phi's own tabs) | Everything, including the permission methods | Never limited |
| `app:<id>` | Nothing until the person approves its manifest, then exactly the manifest's grants | A manifest asking for more waits for approval; one asking for less loses the dropped grants at once; the person can revoke any grant |
| `rule:<id>` (Core rules such as the TODO rule) | What the rule declares in code, granted at start | Shown in the panel; the person can revoke, and that is kept until the rule's declared grants change |
| Anything else (`assistant`, `conn:gmail` until Days 17 and 18) | Nothing | Default deny |

The checks, for anyone but the person:

- **Read** an item: a read grant for its type. A list or search with no type covers only readable
  types. A link shows only if the item at its other end is readable too, so no title leaks.
- **Create**: a write grant for the type. **Change or delete**: read and write, because the answer
  is the item itself. An app's items always carry the app as `origin`; it cannot borrow another.
- **Links**: a grant for the link name, and read on both ends.
- **Undo**: only batches the app made itself, and only while it still holds their grants.
- **Events**: filtered with the same read rules, per actor, at the moment of sending.
- **Permission and identity methods** (`permissions`, `installApp`, `approveApp`, `revokeGrant`,
  `uninstallApp`, `identity`): the person only.

Grants are read from the database on every call. There is no cache, so a revoke applies to the
very next call and the next event delivery.

## How an app reaches the Core

```
app frame (its own origin)                 shell page (Phi's origin)                Core Worker
  SDK connect()  -- postMessage(exact shell origin) -->  AppBridge  -- BroadcastChannel -->  CoreHost
                 <-- postMessage(exact app origin) ---              <-- (events per actor) --
```

1. The shell mounts each app frame with `sandbox="allow-scripts allow-same-origin"` on the app's
   own origin, and registers the frame's window, origin and app id with the bridge.
2. The bridge rejects any message whose `source` is not a mounted frame, or whose `origin` is not
   the one it was mounted with (a frame that navigated away). It checks the message's shape too.
   This follows MDN's postMessage advice: verify `origin` and `source`, verify the syntax, and
   always send to an exact target origin, never `*`.
3. The bridge writes the actor itself, so an app cannot claim to be the person or another app,
   and prefixes request ids per frame, so no app can collect another's stored answers. The Core
   also refuses a stored answer to any actor other than the one who asked.
4. The Core sends events to each actor separately, already filtered; the bridge passes an app only
   its own.

## Using it

```ts
// In the shell (the person):
await core.installApp({ id: 'app:tasks', name: 'Tasks', version: '1.0.0',
  permissions: { read: ['task', 'person'], write: ['task'], links: ['assigned_to'] } }, { approve: true })
bridge.mount('app:tasks', frame.contentWindow, 'https://tasks.apps.example')
await core.revokeGrant('app:tasks', { access: 'write', target: 'task' })
const panel = await core.permissions()   // every app and rule: requested, granted, missing

// In the app:
import { connect } from '@phi/sdk'
const phi = connect()
await phi.items.create({ type: 'task', title: 'Send pricing' })
phi.events.subscribe({ itemTypes: ['task'] }, refresh)
```

## Device identity

On first run the Core makes an Ed25519 key pair. The private key stays in the key store (in
browsers a non-extractable `CryptoKey` in IndexedDB, which script can use to sign but never read);
the public key and its SHA-256 id go into `meta`, next to the device id that already ends every
HLC timestamp. The person can see it with `identity()`. Ed25519 is in Web Crypto in Chrome 137+,
Firefox 129+ and Safari 17+ (caniuse). If the key is lost, a new one is made and the device id stays.
The optional relay account that builds on it is designed in [ACCOUNTS.md](ACCOUNTS.md).

## Tests

- `test/permissions.test.ts`: manifests, install and approve, updates, revoke, the panel, every
  check above, events per actor, through the Core host, rules under grants, schema upgrade.
- `test/bridge.test.ts`: the bridge with fake windows (unmounted, navigated, malformed, isolation).
- `test/identity.test.ts`: first run, signing, lost key, file store (Node), IndexedDB (browsers).
- `packages/sdk/e2e/apps.e2e.test.ts`: in Chromium, Firefox and WebKit, an app in a sandboxed frame
  on a second origin, an unmounted frame, a revoke, and the identity surviving a reload.

## Differences from the Day 2 document

- **Protocol version 2.** Events carry an `audience` (the actor they were filtered for) and a
  `throughSeq`; `eventsSince` returns a page `{ events, throughSeq, more }`. Needed because a
  filtered client sees gaps in `seq`.
- **The device id is kept.** Day 4 said Day 6 would replace the random device id with the key. It
  is kept instead and the key is added beside it, because the id is already inside every logged
  timestamp; changing it would rewrite history before sync.
- **Write does not imply read.** An app may create items of a type it cannot read, but changing or
  deleting one needs both.
- **Rule grants** are declared in code and granted at start; Day 2 said "shown in the permissions
  panel", which the panel data now does.
- **Apps learn the shell's origin** from a `phiShell` URL parameter the shell sets. A page that
  frames an app with a false value only talks to itself; it gains nothing from the Core. Reviewed
  again on Day 23.
- Migration 3 adds `principals` and `grants`, and an `actor` column on `requests`. Additive only.
