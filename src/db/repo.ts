import type { DB } from './index.js';
import type { Pick } from '../engine/types.js';

export interface Subscriber {
  id: number;
  channel: string;
  external_id: string;
  username: string | null;
  language: string | null;
  status: 'active' | 'blocked';
  state: string;
  created_at: string;
}

export interface Publication {
  id: number;
  pick_id: string;
  batch_id: string;
  destination: string;
  snapshot: string;
  status: 'open' | 'won' | 'lost' | 'void';
  score: string | null;
  published_at: string;
  resolved_at: string | null;
}

export interface Delivery {
  id: number;
  publication_id: number | null;
  subscriber_id: number;
  kind: 'pick' | 'result' | 'summary';
  message_id: number | null;
}

const DEST = 'telegram_bot';

export class Repo {
  constructor(private readonly db: DB) {}

  // Subscribers -------------------------------------------------------------

  upsertSubscriber(externalId: string, username: string | null): Subscriber {
    this.db
      .prepare(
        `INSERT INTO subscribers (external_id, username) VALUES (?, ?)
         ON CONFLICT (channel, external_id) DO UPDATE SET username = excluded.username`,
      )
      .run(externalId, username);
    return this.getSubscriber(externalId)!;
  }

  getSubscriber(externalId: string): Subscriber | undefined {
    return this.db
      .prepare(`SELECT * FROM subscribers WHERE channel = ? AND external_id = ?`)
      .get(DEST, externalId) as Subscriber | undefined;
  }

  setLanguage(id: number, language: string): void {
    this.db.prepare(`UPDATE subscribers SET language = ?, status = 'active', state = 'free' WHERE id = ?`).run(language, id);
  }

  setBlocked(id: number): void {
    this.db.prepare(`UPDATE subscribers SET status = 'blocked', state = 'blocked' WHERE id = ?`).run(id);
  }

  activeSubscribers(): Subscriber[] {
    return this.db
      .prepare(`SELECT * FROM subscribers WHERE channel = ? AND status = 'active' AND language IS NOT NULL`)
      .all(DEST) as unknown as Subscriber[];
  }

  // Batches and publications -------------------------------------------------

  batchPublished(batchId: string): boolean {
    return !!this.db.prepare(`SELECT 1 FROM batches WHERE id = ? AND published_at IS NOT NULL`).get(batchId);
  }

  markBatchPublished(batchId: string, source: string, generatedAt: string): void {
    this.db
      .prepare(
        `INSERT INTO batches (id, source, generated_at, published_at) VALUES (?, ?, ?, datetime('now'))
         ON CONFLICT (id) DO UPDATE SET published_at = datetime('now')`,
      )
      .run(batchId, source, generatedAt);
  }

  insertPublication(pick: Pick, batchId: string): number {
    const res = this.db
      .prepare(`INSERT INTO publications (pick_id, batch_id, destination, snapshot) VALUES (?, ?, ?, ?)`)
      .run(pick.id, batchId, DEST, JSON.stringify(pick));
    return Number(res.lastInsertRowid);
  }

  getPublicationByPick(pickId: string): Publication | undefined {
    return this.db
      .prepare(`SELECT * FROM publications WHERE pick_id = ? AND destination = ?`)
      .get(pickId, DEST) as Publication | undefined;
  }

  openPublications(): Publication[] {
    return this.db
      .prepare(`SELECT * FROM publications WHERE destination = ? AND status = 'open' ORDER BY id`)
      .all(DEST) as unknown as Publication[];
  }

  resolvePublication(id: number, status: Publication['status'], score: string | null): void {
    this.db
      .prepare(`UPDATE publications SET status = ?, score = ?, resolved_at = datetime('now') WHERE id = ? AND status = 'open'`)
      .run(status, score, id);
  }

  /** Resolved publications, newest first. */
  resolved(limit: number): Publication[] {
    return this.db
      .prepare(
        `SELECT * FROM publications WHERE destination = ? AND status != 'open'
         ORDER BY resolved_at DESC, id DESC LIMIT ?`,
      )
      .all(DEST, limit) as unknown as Publication[];
  }

  // Deliveries ----------------------------------------------------------------

  insertDelivery(d: Omit<Delivery, 'id'> & { error?: string | null }): void {
    this.db
      .prepare(`INSERT INTO deliveries (publication_id, subscriber_id, kind, message_id, error) VALUES (?, ?, ?, ?, ?)`)
      .run(d.publication_id, d.subscriber_id, d.kind, d.message_id, d.error ?? null);
  }

  pickDeliveries(publicationId: number): Array<Delivery & { external_id: string; status: string }> {
    return this.db
      .prepare(
        `SELECT d.*, s.external_id, s.status FROM deliveries d JOIN subscribers s ON s.id = d.subscriber_id
         WHERE d.publication_id = ? AND d.kind = 'pick' AND d.message_id IS NOT NULL`,
      )
      .all(publicationId) as unknown as Array<Delivery & { external_id: string; status: string }>;
  }

  /** Message id of the pick post this subscriber received for a publication. */
  pickMessageId(publicationId: number, subscriberId: number): number | undefined {
    const row = this.db
      .prepare(
        `SELECT message_id FROM deliveries WHERE publication_id = ? AND subscriber_id = ? AND kind = 'pick'
         AND message_id IS NOT NULL ORDER BY id DESC LIMIT 1`,
      )
      .get(publicationId, subscriberId) as { message_id: number } | undefined;
    return row?.message_id;
  }

  // Summaries -------------------------------------------------------------------

  summarySent(lastPublicationId: number): boolean {
    return !!this.db
      .prepare(`SELECT 1 FROM summaries WHERE destination = ? AND last_publication = ?`)
      .get(DEST, lastPublicationId);
  }

  insertSummary(lastPublicationId: number, wins: number, total: number): void {
    this.db
      .prepare(`INSERT INTO summaries (destination, last_publication, wins, total) VALUES (?, ?, ?, ?)`)
      .run(DEST, lastPublicationId, wins, total);
  }
}
