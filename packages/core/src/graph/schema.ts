/**
 * The graph schema: items, links, operations, a full-text index, and a meta table.
 *
 * Migrations are additive only (Day 2 sync rule): new tables or new columns with
 * defaults, never a rename or a drop. `PRAGMA user_version` records how many
 * have run, so opening an older database upgrades it in place.
 */
import type { StoragePort } from '../storage/port.ts'

export const migrations: readonly string[] = [
  // 1: Day 4 graph.
  `
  CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;

  CREATE TABLE items (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    title TEXT NOT NULL,
    props TEXT NOT NULL CHECK (json_valid(props)),
    body_ref TEXT,
    origin TEXT NOT NULL,
    source_key TEXT,
    search_text TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1))
  ) STRICT;
  CREATE INDEX items_type ON items (type) WHERE deleted = 0;
  CREATE UNIQUE INDEX items_source ON items (origin, source_key) WHERE source_key IS NOT NULL;

  -- One row per link, indexed at both ends, so opening either item finds it
  -- and a link can never be half-deleted.
  CREATE TABLE links (
    id TEXT PRIMARY KEY,
    from_id TEXT NOT NULL REFERENCES items (id),
    to_id TEXT NOT NULL REFERENCES items (id),
    name TEXT NOT NULL,
    origin TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1))
  ) STRICT;
  CREATE INDEX links_from ON links (from_id, name) WHERE deleted = 0;
  CREATE INDEX links_to ON links (to_id, name) WHERE deleted = 0;
  CREATE UNIQUE INDEX links_live ON links (from_id, to_id, name) WHERE deleted = 0;

  -- Every change, in order. Written in the same transaction as the change itself.
  CREATE TABLE operations (
    seq INTEGER PRIMARY KEY,
    op_id TEXT NOT NULL UNIQUE,
    hlc TEXT NOT NULL,
    actor TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('item.create', 'item.set', 'item.delete', 'link.add', 'link.remove')),
    target TEXT NOT NULL,
    field TEXT,
    before TEXT CHECK (before IS NULL OR json_valid(before)),
    after TEXT CHECK (after IS NULL OR json_valid(after)),
    batch_id TEXT NOT NULL
  ) STRICT;
  CREATE INDEX operations_batch ON operations (batch_id);
  CREATE INDEX operations_target ON operations (target);

  -- Full-text search over live items, kept in step by triggers so search and
  -- data always commit together (external-content FTS5, sqlite.org/fts5.html).
  CREATE VIRTUAL TABLE items_fts USING fts5 (
    title, search_text, content = 'items', content_rowid = 'rowid',
    tokenize = 'unicode61 remove_diacritics 2'
  );
  CREATE TRIGGER items_fts_insert AFTER INSERT ON items WHEN new.deleted = 0 BEGIN
    INSERT INTO items_fts (rowid, title, search_text) VALUES (new.rowid, new.title, new.search_text);
  END;
  CREATE TRIGGER items_fts_update AFTER UPDATE ON items BEGIN
    INSERT INTO items_fts (items_fts, rowid, title, search_text)
      SELECT 'delete', old.rowid, old.title, old.search_text WHERE old.deleted = 0;
    INSERT INTO items_fts (rowid, title, search_text)
      SELECT new.rowid, new.title, new.search_text WHERE new.deleted = 0;
  END;
  CREATE TRIGGER items_fts_delete AFTER DELETE ON items WHEN old.deleted = 0 BEGIN
    INSERT INTO items_fts (items_fts, rowid, title, search_text)
      VALUES ('delete', old.rowid, old.title, old.search_text);
  END;
  `,
  // 2: Day 5. The answer to each write another tab or frame sent, kept in the
  // same transaction as the write. If the leader changes before the answer
  // arrives, the sender resends and gets the stored answer instead of a second
  // write. Old rows are pruned; a resend only ever comes within seconds.
  `
  CREATE TABLE requests (
    n INTEGER PRIMARY KEY,
    request_id TEXT NOT NULL UNIQUE,
    response TEXT NOT NULL CHECK (json_valid(response))
  ) STRICT;
  `,
  // 3: Day 6 permissions. A principal is an app or a rule. Each grant is one
  // row (read a type, write a type, or create a link name), so revoking one
  // grant is deleting one row, and the next call already sees it gone.
  // Stored answers remember who asked, so one app can never collect another
  // app's answer by reusing its request id.
  `
  CREATE TABLE principals (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('app', 'rule')),
    name TEXT NOT NULL,
    requested TEXT NOT NULL CHECK (json_valid(requested)),
    manifest TEXT CHECK (manifest IS NULL OR json_valid(manifest)),
    awaiting_approval INTEGER NOT NULL DEFAULT 1 CHECK (awaiting_approval IN (0, 1)),
    installed_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  ) STRICT;

  CREATE TABLE grants (
    principal TEXT NOT NULL REFERENCES principals (id),
    access TEXT NOT NULL CHECK (access IN ('read', 'write', 'link')),
    target TEXT NOT NULL,
    granted_at TEXT NOT NULL,
    PRIMARY KEY (principal, access, target)
  ) STRICT, WITHOUT ROWID;

  ALTER TABLE requests ADD COLUMN actor TEXT NOT NULL DEFAULT 'user';
  `,
]

/** Brings the database up to the latest schema. Safe to call on every open. */
export function migrate(port: StoragePort): number {
  port.exec('PRAGMA foreign_keys = ON')
  const current = Number(port.all('PRAGMA user_version')[0]?.user_version ?? 0)
  for (let version = current; version < migrations.length; version++) {
    port.transaction(() => {
      port.exec(migrations[version] as string)
      port.exec(`PRAGMA user_version = ${version + 1}`)
    })
  }
  return migrations.length
}
