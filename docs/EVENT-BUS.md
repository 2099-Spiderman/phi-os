# Phi event bus (Day 5, 17 Dec 2026)

The event bus tells every part of Phi about a change the moment it is committed. Day 5 builds it in
`packages/core`, following the Day 2 architecture; differences are listed at the end.

## Pieces

| File | What it does |
|---|---|
| `src/events/events.ts` | The event shape, filters, and turning log operations into events. |
| `src/events/bus.ts` | `EventBus`: reads committed operations from the log and delivers them to subscribers, coalesced per frame (16 ms). |
| `src/events/rules.ts` | `RuleRunner`: durable subscribers ("rules") that resume where they stopped after a crash. |
| `src/events/todo-rule.ts` | The TODO rule from use case 1: a TODO line in a note becomes a linked task. |
| `src/host/protocol.ts` | The message envelope between the Core and tabs or frames (version 2 since Day 6). |
| `src/host/transport.ts` | The transport port; a BroadcastChannel transport for browsers and Node. |
| `src/host/server.ts` | `CoreHost`: the leader's Core. Answers requests, broadcasts events, applies each write once. |
| `src/host/client.ts` | `CoreClient`: what a tab or frame uses. Resends until answered, catches up after a leader change. |
| `src/host/leader.ts` | `serveAsLeader`: Web Lock leader election; the next tab takes over when the leader closes. |

## Event shape

```ts
{
  topic: 'item.created' | 'item.updated' | 'item.deleted' | 'link.added' | 'link.removed',
  itemType: 'task',              // for links: the type of the `from` item
  id: '0193...',                 // item id, or link id for link events
  link?: { name, fromId, toId, fromType, toType },
  changedFields?: ['title', 'props.due'],   // item.updated only
  actor: 'app:tasks',            // user, app:*, rule:*, conn:*
  batchId: '0193...',            // one user action
  hlc: '...',                    // time order
  seq: 42,                       // place in the operation log
}
```

Events carry ids, never item data. A subscriber that wants the new title asks the Core, so
permissions apply in one place: the read. Since Day 6 the Core also sends each actor only the
events its grants cover (see [PERMISSIONS.md](PERMISSIONS.md)).

## Using it

```ts
import { EventBus, RuleRunner, todoRule, openGraph } from '@phi/core'

const graph = await openGraph()
const bus = new EventBus(graph)
bus.subscribe({ itemTypes: ['task'], topics: ['item.*'] }, (events) => refreshTaskList(events))
new RuleRunner(graph, [todoRule]).start()
```

In a browser, each tab does this instead (see `packages/core/e2e/app/` for a working example):

```ts
// core-worker.ts, one per tab: only the tab that wins the lock opens the database
serveAsLeader({ open: () => openGraph(), onLeader: (host) => new RuleRunner(host.graph, [todoRule]).start() })

// any page or frame
const phi = new CoreClient(broadcastTransport())   // Phi's own pages act as the person; apps use @phi/sdk
phi.subscribe({ itemTypes: ['task'] }, (events) => refreshTaskList(events))
await phi.createItem({ type: 'task', title: 'Send pricing' })
```

## Rules the code enforces

1. **After commit, never before.** The graph calls its commit listeners only after the outermost
   batch commits, and the bus reads events from the log, so a rolled-back write emits nothing. A
   flush forced inside an open batch waits for the commit.
2. **In order.** Events come from the log in `seq` order, which is commit order, so events about one
   item arrive in the order they happened. Clients drop any event they have already seen.
3. **Coalesced, never dropped.** All events committed within 16 ms go out as one delivery per
   subscriber. Bursts larger than one log page (1,000 operations) are read in pages and still
   delivered whole.
4. **Rules resume, never skip, never repeat.** A rule's writes and its cursor (`rule_cursor:<id>` in
   `meta`) commit in one transaction. A rule ignores its own writes. A new rule starts at the end of
   the log. A rule that throws on an event has its writes for that event rolled back, the event is
   skipped and reported, and the rule carries on.
5. **One leader.** Every tab's Worker asks for the Web Lock `phi-core-leader`; only the holder opens
   the database. When its tab closes, the browser releases the lock and the next tab's Worker takes
   over, retrying the open while the old Worker's file handles close.
6. **No lost or doubled writes across a handover.** Clients resend unanswered requests (same id)
   every 500 ms and at once when a new leader announces itself. The Core stores each write's answer
   in the `requests` table in the same transaction as the write, so a resend gets the stored answer.
7. **No missed events across a handover.** A new leader announces its log position; a client that
   is behind fetches the gap with `eventsSince` before delivering live events.

## Differences from the Day 2 document

- Coalescing uses a 16 ms timer rather than `requestAnimationFrame`, because the Core runs in a
  Worker, where animation frames are not available in every browser.
- An undone delete is reported as `item.updated` with `changedFields: ['deleted']` (not a sixth
  topic), so the five graph topics from Day 2 are unchanged.
- Permission filtering of events arrived on Day 6, in `server.ts` (per actor, at send time).
- Notes gained an optional plain-text `text` prop so the TODO rule (and search) can read note text
  before the Notes app's Yjs documents exist (Week 2).
- Schema migration 2 adds the `requests` table. It is additive, as the sync rule requires.
