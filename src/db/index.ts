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
-- Every send looks deliveries up by publication and member; without these each lookup reads the whole table.
CREATE INDEX IF NOT EXISTS deliveries_pub_sub ON deliveries (publication_id, subscriber_id, kind);
CREATE INDEX IF NOT EXISTS deliveries_sub ON deliveries (subscriber_id, kind);
CREATE INDEX IF NOT EXISTS publications_status ON publications (status, published_at);

-- Groups: members are split into groups by priority, and everyone in a group gets the same picks
-- of a batch. One row per pick a group was given (its record is the record of these picks).
CREATE TABLE IF NOT EXISTS group_picks (
  batch_id       TEXT NOT NULL,
  grp            INTEGER NOT NULL,
  publication_id INTEGER NOT NULL,
  position       INTEGER NOT NULL,
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (batch_id, grp, publication_id)
);
CREATE INDEX IF NOT EXISTS group_picks_grp ON group_picks (grp, created_at);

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

-- Durable jobs: warm-up steps and deliveries that are waiting for a pick. Survive restarts.
CREATE TABLE IF NOT EXISTS jobs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  kind          TEXT NOT NULL,               -- warmup:streak | warmup:testimonials | warmup:ready | warmup:offer | deliver
  subscriber_id INTEGER NOT NULL,
  payload       TEXT NOT NULL DEFAULT '{}',
  due_at        TEXT NOT NULL,               -- ISO
  status        TEXT NOT NULL DEFAULT 'pending', -- pending | done | failed | cancelled
  attempts      INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS jobs_due ON jobs (status, due_at);

-- Telegram file ids of images already uploaded: each image is fetched and uploaded once.
CREATE TABLE IF NOT EXISTS media_cache (
  key        TEXT PRIMARY KEY,
  file_id    TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Append-only log of everything that happens with a user: what we sent, what they did.
-- The source for profiles, reports and the agent's learning. is_test = made in test mode.
CREATE TABLE IF NOT EXISTS events (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  subscriber_id INTEGER,
  type          TEXT NOT NULL,               -- e.g. sent.pick, user.tap, offer.shown, purchase
  data          TEXT NOT NULL DEFAULT '{}',  -- JSON details
  is_test       INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS events_sub ON events (subscriber_id, type, created_at);
CREATE INDEX IF NOT EXISTS events_type ON events (type, created_at);

-- Premium subscriptions. Active while ends_at is in the future; a renewal extends ends_at.
CREATE TABLE IF NOT EXISTS subscriptions (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  subscriber_id INTEGER NOT NULL,
  plan_id       TEXT NOT NULL,
  starts_at     TEXT NOT NULL,               -- ISO
  ends_at       TEXT NOT NULL,               -- ISO
  amount        REAL NOT NULL,
  currency      TEXT NOT NULL,
  provider      TEXT NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS subscriptions_sub ON subscriptions (subscriber_id, ends_at);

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

-- Recurring Premium (weekly / monthly), charged by the payment provider every period.
-- Access itself is the rows in \`subscriptions\` (one per paid period); this is the billing agreement.
CREATE TABLE IF NOT EXISTS recurring (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  subscriber_id      INTEGER NOT NULL,
  plan_id            TEXT NOT NULL,              -- premium-week | premium-month
  offer_id           INTEGER NOT NULL,           -- the plan offer it was bought from (revenue)
  provider           TEXT NOT NULL,              -- simulated | kunfupay
  session_id         TEXT NOT NULL UNIQUE,       -- provider subscription session id
  checkout_url       TEXT,
  status             TEXT NOT NULL DEFAULT 'pending', -- pending | active | past_due | canceled | suspended
  renews             INTEGER NOT NULL DEFAULT 0,  -- 1 = the next period will be charged
  current_period_end TEXT,                        -- ISO, end of the last paid period
  failed_payments    INTEGER NOT NULL DEFAULT 0,  -- in a row
  cancel_reason      TEXT,                        -- user | owner | provider | dispute | refund | suspended
  canceled_at        TEXT,
  created_at         TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at         TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS recurring_sub ON recurring (subscriber_id, status);

-- Public results channel: the post of each free pick and of its result.
CREATE TABLE IF NOT EXISTS channel_posts (
  publication_id    INTEGER PRIMARY KEY,
  message_id        INTEGER NOT NULL,
  result_message_id INTEGER,
  attempts          INTEGER NOT NULL DEFAULT 0,
  posted_at         TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS support_tickets (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  subscriber_id  INTEGER NOT NULL,
  category       TEXT NOT NULL,              -- opinion | problem | payment | other
  text           TEXT NOT NULL,
  has_media      INTEGER NOT NULL DEFAULT 0, -- a screenshot or file came with it
  status         TEXT NOT NULL DEFAULT 'open', -- open | answered | closed
  answer         TEXT,
  answered_at    TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

-- What a buyer thought of a paid pick once it settled: stars, then one written message.
-- One row per member per paid pick; read by the owners only, never shown to other members.
CREATE TABLE IF NOT EXISTS feedback (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  subscriber_id  INTEGER NOT NULL,
  publication_id INTEGER NOT NULL,              -- the paid pick it is about
  product        TEXT NOT NULL,
  result         TEXT NOT NULL,                 -- won | lost: how the pick ended
  stars          INTEGER,                       -- 1–5, empty until the member taps
  text           TEXT,                          -- what they wrote, empty until they write
  asked_at       TEXT NOT NULL DEFAULT (datetime('now')),
  rated_at       TEXT,
  UNIQUE (subscriber_id, publication_id)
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
  // Profile: who the user is (from Telegram) and where they came from.
  addColumn(db, 'subscribers', 'first_name', 'TEXT');
  addColumn(db, 'subscribers', 'last_name', 'TEXT');
  addColumn(db, 'subscribers', 'tg_language', 'TEXT'); // language of their Telegram app
  addColumn(db, 'subscribers', 'country', 'TEXT'); // as the member typed it; standardised later
  addColumn(db, 'subscribers', 'offered_at', 'TEXT'); // when the last offer was sent: free picks wait after it (Repo.offerQuietMs)
  addColumn(db, 'subscribers', 'region', 'TEXT'); // the region button they tapped: eu | latam | usa | africa
  addColumn(db, 'subscribers', 'is_premium', 'INTEGER');
  addColumn(db, 'subscribers', 'source', 'TEXT'); // campaign tag from the /start link, or 'referral'
  addColumn(db, 'subscribers', 'last_seen_at', 'TEXT');
  addColumn(db, 'subscribers', 'blocked_at', 'TEXT');
  // 'all' = broadcast to every subscriber (resumable); 'direct' = sent to chosen users only.
  // Rows from before this column existed are marked direct so they are never re-broadcast.
  if (addColumn(db, 'publications', 'audience', "TEXT NOT NULL DEFAULT 'direct'")) {
    db.exec(`UPDATE publications SET audience = 'direct'`);
  }
  // Results resolved before this moment are never re-sent by the reconciler.
  db.prepare(`INSERT OR IGNORE INTO meta (key, value) VALUES ('reconcile_since', datetime('now'))`).run();
  addColumn(db, 'subscribers', 'ref_code', 'TEXT');
  addColumn(db, 'subscribers', 'referred_by', 'INTEGER');
  addColumn(db, 'subscribers', 'referral_gifts', 'INTEGER NOT NULL DEFAULT 0');
  // Blocked by an owner (/block): unlike /stop, the member cannot come back with /start.
  addColumn(db, 'subscribers', 'banned', 'INTEGER NOT NULL DEFAULT 0');
  addColumn(db, 'subscribers', 'bot', 'TEXT'); // username of the Telegram bot the member first started (set once)
  addColumn(db, 'subscribers', 'activated_at', 'TEXT'); // when an imported member was sent the activation promo
  addColumn(db, 'subscribers', 'grp', 'INTEGER'); // the member's group (1 = sent first); see Repo.regroup
  // Free picks a member was sent on `free_day` (UTC): the daily limit reads these two, so it costs
  // nothing per member. When the columns are new, members already sent free picks today start with
  // that count (read from the newest deliveries only, so it stays quick on a large table).
  if (addColumn(db, 'subscribers', 'free_day', 'TEXT')) {
    addColumn(db, 'subscribers', 'free_today', 'INTEGER NOT NULL DEFAULT 0');
    db.exec(`UPDATE subscribers SET free_day = date('now'), free_today = t.n FROM (
               SELECT d.subscriber_id AS sid, COUNT(*) AS n FROM deliveries d JOIN publications p ON p.id = d.publication_id
                WHERE d.id > (SELECT COALESCE(MAX(id), 0) FROM deliveries) - 600000
                  AND d.kind = 'pick' AND d.message_id IS NOT NULL AND p.product = 'free' AND d.sent_at >= date('now')
                GROUP BY d.subscriber_id) AS t
             WHERE subscribers.id = t.sid`);
  }
  addColumn(db, 'deliveries', 'stage', 'INTEGER'); // the member's funnel stage when this was sent (free picks and results keep it here, not in an event)
  addColumn(db, 'subscribers', 'stage', 'INTEGER'); // funnel stage 0–10 (see core/funnel.ts), refreshed every few minutes
  // How many members moved from one funnel stage to another, per day: how the funnel is going.
  db.exec(`CREATE TABLE IF NOT EXISTS funnel_moves (
    day        TEXT NOT NULL,
    from_stage INTEGER NOT NULL,
    to_stage   INTEGER NOT NULL,
    n          INTEGER NOT NULL,
    PRIMARY KEY (day, from_stage, to_stage)
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS subscribers_grp ON subscribers (grp)`);
  db.exec(`CREATE INDEX IF NOT EXISTS purchases_sub ON purchases (subscriber_id, status)`);
  // Access periods paid by a recurring agreement point to it.
  addColumn(db, 'subscriptions', 'recurring_id', 'INTEGER');
  // Support agent: the drafted answer waiting for an owner's approval.
  addColumn(db, 'support_tickets', 'draft', 'TEXT');
  addColumn(db, 'support_tickets', 'draft_escalate', 'TEXT'); // why a person should answer, if the agent says so
  addColumn(db, 'support_tickets', 'answered_by', 'TEXT'); // 'draft' (approved as drafted) | 'owner'
  return db;
}

/** Adds a column if missing. Returns true when it was added now. */
function addColumn(db: DB, table: string, column: string, definition: string): boolean {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (cols.some((c) => c.name === column)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  return true;
}
