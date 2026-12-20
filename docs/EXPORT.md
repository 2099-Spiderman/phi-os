# Phi export format, version 1 (Day 7, 20 Dec 2026)

Phi can write the whole graph as one JSON document, so a person's data never depends on one
browser keeping it. The person asks for it with `exportGraph()` (the shell's "Export my data"
button from Day 8). Apps cannot call it.

```json
{
  "format": "phi-export",
  "version": 1,
  "exportedAt": "2026-12-20T10:00:00.000Z",
  "deviceId": "0b6f…",
  "schemaVersion": 3,
  "lastSeq": 1234,
  "items": [ { "id", "type", "title", "props", "bodyRef", "origin", "sourceKey", "createdAt", "updatedAt", "deleted" } ],
  "links": [ { "id", "fromId", "toId", "name", "origin", "createdAt", "updatedAt", "deleted" } ]
}
```

- **Items** are exactly as the Core returns them. `type` is one of person, note, task, event, file,
  message; `props` follows that type's schema in `packages/core/src/graph/types.ts`. `createdAt`
  and `updatedAt` are hybrid logical clock values (see DATA-GRAPH.md).
- **Links** are stored once, from `fromId` to `toId`, with one of the ten link names in
  `types.ts`. The reverse label ("mentioned in") is not stored; it comes from the name.
- **Deleted** items and removed links are included with `deleted: true`, because undo can still
  bring them back.
- Both lists are sorted by id, which sorts by creation time (UUIDv7).
- Not in version 1: file contents (they arrive with the Files app in Week 2), the operation log,
  and grants. A later version adds fields; it never renames or drops one, like the schema.

Importing an export is part of Day 24 (sync and restore).
