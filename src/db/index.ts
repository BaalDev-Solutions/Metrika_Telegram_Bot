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

CREATE TABLE IF NOT EXISTS offers (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id  TEXT NOT NULL,
  price       REAL NOT NULL,
  currency    TEXT NOT NULL,
  cap         INTEGER NOT NULL,              -- real cap: the offer closes when reached
  deadline    TEXT NOT NULL,                 -- real deadline (ISO)
  reason      TEXT NOT NULL,                 -- streak | after_win
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS purchases (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  offer_id      INTEGER NOT NULL,
  subscriber_id INTEGER NOT NULL,
  provider      TEXT NOT NULL,               -- simulated | kunfupay
  payment_ref   TEXT,
  amount        REAL NOT NULL,
  currency      TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'paid',
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS checkouts (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  provider      TEXT NOT NULL,               -- kunfupay
  session_id    TEXT NOT NULL UNIQUE,        -- Kunfupay checkout session id
  offer_id      INTEGER NOT NULL,
  subscriber_id INTEGER NOT NULL,
  url           TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'pending', -- pending | completed | failed
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (offer_id, subscriber_id)
);

CREATE TABLE IF NOT EXISTS webhook_events (
  event_id    TEXT PRIMARY KEY,               -- deduplication: deliveries can repeat
  provider    TEXT NOT NULL,
  event_type  TEXT NOT NULL,
  body        TEXT NOT NULL,
  received_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS followups (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  subscriber_id INTEGER NOT NULL,
  offer_id      INTEGER NOT NULL,
  step          INTEGER NOT NULL,            -- position in the playbook
  kind          TEXT NOT NULL,               -- interest | record | expiring
  due_at        TEXT NOT NULL,               -- ISO
  status        TEXT NOT NULL DEFAULT 'pending', -- pending | sent | cancelled
  UNIQUE (subscriber_id, offer_id, step)
);

-- One row per offer shown to a user: which playbook the sales agent chose and what happened.
CREATE TABLE IF NOT EXISTS sale_decisions (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  subscriber_id INTEGER NOT NULL,
  offer_id      INTEGER NOT NULL,
  policy        TEXT NOT NULL,               -- followups
  arm           TEXT NOT NULL,               -- playbook id
  outcome       TEXT NOT NULL DEFAULT 'pending', -- pending | bought | no | expired
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  outcome_at    TEXT,
  UNIQUE (subscriber_id, offer_id, policy)
);

-- The pick chosen for a user's offer (its odds set the price; it is delivered on purchase).
CREATE TABLE IF NOT EXISTS reserved_picks (
  subscriber_id INTEGER NOT NULL,
  offer_id      INTEGER NOT NULL,
  pick_id       TEXT NOT NULL,
  snapshot      TEXT NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (subscriber_id, offer_id)
);

-- Legs of combo publications and their results.
CREATE TABLE IF NOT EXISTS combo_legs (
  publication_id INTEGER NOT NULL,
  pick_id        TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'open',   -- open | won | lost | void
  PRIMARY KEY (publication_id, pick_id)
);

-- Guarantee after a lost paid product: offered, then claimed (free STAKE 10) or declined.
CREATE TABLE IF NOT EXISTS guarantees (
  subscriber_id  INTEGER NOT NULL,
  publication_id INTEGER NOT NULL,
  status         TEXT NOT NULL DEFAULT 'offered',
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (subscriber_id, publication_id)
);

CREATE TABLE IF NOT EXISTS testimonials (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  subscriber_id  INTEGER NOT NULL,
  publication_id INTEGER,                    -- the winning pick it refers to
  author         TEXT NOT NULL,              -- first name, as shown to others
  text           TEXT NOT NULL,
  consent        INTEGER NOT NULL DEFAULT 0, -- the member agreed to share it
  approved       INTEGER NOT NULL DEFAULT 0, -- an admin checked it
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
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
  // Prototype migration: the first follow-ups table had no `step` column.
  const old = db.prepare(`PRAGMA table_info(followups)`).all() as Array<{ name: string }>;
  if (old.length > 0 && !old.some((c) => c.name === 'step')) db.exec('DROP TABLE followups');
  db.exec(SCHEMA);
  // Columns added after the first prototype run.
  addColumn(db, 'publications', 'product', "TEXT NOT NULL DEFAULT 'free'");
  addColumn(db, 'subscribers', 'awaiting', 'TEXT');
  addColumn(db, 'subscribers', 'ref_code', 'TEXT');
  addColumn(db, 'subscribers', 'referred_by', 'INTEGER');
  addColumn(db, 'subscribers', 'referral_gifts', 'INTEGER NOT NULL DEFAULT 0');
  return db;
}

function addColumn(db: DB, table: string, column: string, definition: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}
