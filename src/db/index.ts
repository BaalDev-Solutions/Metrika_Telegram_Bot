import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS subscribers (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  channel     TEXT NOT NULL DEFAULT 'telegram_bot',
  external_id TEXT NOT NULL,
  username    TEXT,
  language    TEXT,
  status      TEXT NOT NULL DEFAULT 'active',   -- active | blocked
  state       TEXT NOT NULL DEFAULT 'new',      -- new | free | offered | slowed | buyer | recovery | blocked
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (channel, external_id)
);

CREATE TABLE IF NOT EXISTS batches (
  id           TEXT PRIMARY KEY,
  source       TEXT NOT NULL,
  generated_at TEXT NOT NULL,
  published_at TEXT
);

CREATE TABLE IF NOT EXISTS publications (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  pick_id      TEXT NOT NULL,
  batch_id     TEXT NOT NULL,
  destination  TEXT NOT NULL DEFAULT 'telegram_bot',
  snapshot     TEXT NOT NULL,                   -- JSON of the pick at publish time
  status       TEXT NOT NULL DEFAULT 'open',    -- open | won | lost | void
  score        TEXT,
  published_at TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at  TEXT,
  UNIQUE (pick_id, destination)
);

CREATE TABLE IF NOT EXISTS deliveries (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  publication_id INTEGER,
  subscriber_id  INTEGER NOT NULL,
  kind           TEXT NOT NULL,                 -- pick | result | summary
  message_id     INTEGER,
  error          TEXT,
  sent_at        TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS summaries (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  destination      TEXT NOT NULL,
  last_publication INTEGER NOT NULL,            -- newest resolved publication in the window
  wins             INTEGER NOT NULL,
  total            INTEGER NOT NULL,
  sent_at          TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (destination, last_publication)
);
`;

export type DB = DatabaseSync;

export function openDb(path: string): DB {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  return db;
}
