import type { DB } from '../db/index.js';

/**
 * Numbers for the admin dashboard, read straight from the database.
 * Money is split into real and test (simulated payments), so test purchases never
 * inflate the real figures.
 */
export interface Money {
  real: number;
  test: number;
}

const n = (v: unknown) => Number(v ?? 0);
const r2 = (v: number) => Math.round(v * 100) / 100;

export class AdminStats {
  constructor(private readonly db: DB) {}

  private one<T = Record<string, any>>(sql: string, ...params: Array<string | number>): T {
    return (this.db.prepare(sql).get(...params) ?? {}) as T;
  }

  private all<T = Record<string, any>>(sql: string, ...params: Array<string | number>): T[] {
    return this.db.prepare(sql).all(...params) as unknown as T[];
  }

  private revenue(since: string | null): Money {
    const where = since ? `AND created_at >= ${since}` : '';
    const row = this.one(
      `SELECT COALESCE(SUM(CASE WHEN provider != 'simulated' THEN amount END), 0) AS real,
              COALESCE(SUM(CASE WHEN provider = 'simulated' THEN amount END), 0) AS test
       FROM purchases WHERE status = 'paid' ${where}`,
    );
    return { real: r2(n(row.real)), test: r2(n(row.test)) };
  }

  overview(now = new Date()) {
    const iso = now.toISOString();
    const users = this.one(
      `SELECT COUNT(*) AS total,
              SUM(status = 'active' AND language IS NOT NULL) AS active,
              SUM(status = 'active' AND language IS NULL) AS noLanguage,
              SUM(status = 'blocked') AS blocked,
              SUM(created_at >= date('now')) AS newToday,
              SUM(created_at >= datetime('now', '-7 days')) AS new7d,
              SUM(last_seen_at >= datetime('now', '-1 day')) AS seen24h,
              SUM(last_seen_at >= datetime('now', '-7 days')) AS seen7d
       FROM subscribers`,
    );
    const premium = this.one(
      `SELECT COUNT(DISTINCT subscriber_id) AS active,
              COUNT(DISTINCT CASE WHEN ends_at <= ? THEN subscriber_id END) AS expiring3d
       FROM subscriptions WHERE ends_at > ?`,
      new Date(now.getTime() + 3 * 86_400_000).toISOString(),
      iso,
    );
    const payers = this.one(
      `SELECT COUNT(DISTINCT CASE WHEN provider != 'simulated' THEN subscriber_id END) AS real,
              COUNT(DISTINCT CASE WHEN provider = 'simulated' THEN subscriber_id END) AS test,
              COUNT(DISTINCT CASE WHEN provider != 'simulated' AND created_at >= datetime('now', '-30 days') THEN subscriber_id END) AS real30d
       FROM purchases WHERE status = 'paid'`,
    );
    const picks = this.one(
      `SELECT (SELECT COUNT(*) FROM deliveries WHERE kind = 'pick' AND message_id IS NOT NULL AND sent_at >= date('now')) AS sentToday,
              (SELECT COUNT(*) FROM publications WHERE status = 'open') AS open,
              (SELECT COUNT(*) FROM publications WHERE status = 'won' AND resolved_at >= datetime('now', '-7 days')) AS won7d,
              (SELECT COUNT(*) FROM publications WHERE status = 'lost' AND resolved_at >= datetime('now', '-7 days')) AS lost7d`,
    );
    return {
      users: {
        total: n(users.total),
        active: n(users.active),
        noLanguage: n(users.noLanguage),
        blocked: n(users.blocked),
        newToday: n(users.newToday),
        new7d: n(users.new7d),
        seen24h: n(users.seen24h),
        seen7d: n(users.seen7d),
      },
      premium: { active: n(premium.active), expiring3d: n(premium.expiring3d) },
      payers: { real: n(payers.real), test: n(payers.test), real30d: n(payers.real30d) },
      revenue: {
        today: this.revenue(`date('now')`),
        d7: this.revenue(`datetime('now', '-7 days')`),
        d30: this.revenue(`datetime('now', '-30 days')`),
        all: this.revenue(null),
      },
      picks: { sentToday: n(picks.sentToday), open: n(picks.open), won7d: n(picks.won7d), lost7d: n(picks.lost7d) },
    };
  }

  premium(now = new Date()) {
    const iso = now.toISOString();
    const active = this.all<{ id: number; username: string | null; first_name: string | null; plan_id: string; ends_at: string }>(
      `SELECT s.id, s.username, s.first_name, u.plan_id, MAX(u.ends_at) AS ends_at
       FROM subscriptions u JOIN subscribers s ON s.id = u.subscriber_id
       WHERE u.ends_at > ? GROUP BY s.id ORDER BY ends_at`,
      iso,
    );
    const byPlan = this.all<{ plan_id: string; sold: number; revenueReal: number; revenueTest: number }>(
      `SELECT plan_id, COUNT(*) AS sold,
              COALESCE(SUM(CASE WHEN provider NOT IN ('simulated', 'admin') THEN amount END), 0) AS revenueReal,
              COALESCE(SUM(CASE WHEN provider = 'simulated' THEN amount END), 0) AS revenueTest
       FROM subscriptions WHERE plan_id != 'premium-grace' GROUP BY plan_id ORDER BY sold DESC`,
    );
    const ended = this.one(
      `SELECT COUNT(DISTINCT subscriber_id) AS n FROM subscriptions a
       WHERE ends_at <= ? AND ends_at >= ? AND NOT EXISTS (SELECT 1 FROM subscriptions b WHERE b.subscriber_id = a.subscriber_id AND b.ends_at > ?)`,
      iso,
      new Date(now.getTime() - 7 * 86_400_000).toISOString(),
      iso,
    );
    const renewals = this.one(`SELECT COUNT(*) AS n FROM (SELECT subscriber_id FROM subscriptions GROUP BY subscriber_id HAVING COUNT(*) > 1)`);
    // Recurring agreements (weekly / monthly charged automatically).
    const rec = this.one(
      `SELECT
         SUM(CASE WHEN status = 'active' AND renews = 1 THEN 1 ELSE 0 END) AS renewing,
         SUM(CASE WHEN status = 'past_due' THEN 1 ELSE 0 END) AS pastDue,
         SUM(CASE WHEN status = 'canceled' AND cancel_reason = 'user' AND canceled_at > ? THEN 1 ELSE 0 END) AS canceled30d,
         SUM(CASE WHEN (status = 'suspended' OR cancel_reason = 'unpaid') AND canceled_at > ? THEN 1 ELSE 0 END) AS lost30d,
         SUM(CASE WHEN cancel_reason IN ('dispute', 'refund') THEN 1 ELSE 0 END) AS reversed,
         SUM(CASE WHEN status = 'pending' AND created_at > datetime('now', '-1 day') THEN 1 ELSE 0 END) AS checkoutsOpen
       FROM recurring`,
      new Date(now.getTime() - 30 * 86_400_000).toISOString(),
      new Date(now.getTime() - 30 * 86_400_000).toISOString(),
    );
    const renewalsPaid = this.one(
      `SELECT COUNT(*) AS n FROM events WHERE type = 'subscription.payment_succeeded' AND created_at > datetime('now', '-30 days')`,
    );
    const failed = this.one(`SELECT COUNT(*) AS n FROM events WHERE type = 'subscription.payment_failed' AND created_at > datetime('now', '-30 days')`);
    const renewingIds = new Set(this.all<{ subscriber_id: number }>(`SELECT subscriber_id FROM recurring WHERE status IN ('active', 'past_due') AND renews = 1`).map((x) => x.subscriber_id));
    return {
      active: active.map((a) => ({ ...a, renews: renewingIds.has(a.id) })),
      byPlan,
      endedLast7d: n(ended.n),
      renewedUsers: n(renewals.n),
      recurring: {
        renewing: n(rec.renewing),
        pastDue: n(rec.pastDue),
        canceled30d: n(rec.canceled30d),
        lost30d: n(rec.lost30d),
        reversed: n(rec.reversed),
        checkoutsOpen: n(rec.checkoutsOpen),
        paymentsPaid30d: n(renewalsPaid.n),
        paymentsFailed30d: n(failed.n),
      },
    };
  }

  sales() {
    const byProduct = this.all<{ product: string; purchases: number; buyers: number; real: number; test: number }>(
      `SELECT o.product_id AS product, COUNT(*) AS purchases, COUNT(DISTINCT pu.subscriber_id) AS buyers,
              COALESCE(SUM(CASE WHEN pu.provider != 'simulated' THEN pu.amount END), 0) AS real,
              COALESCE(SUM(CASE WHEN pu.provider = 'simulated' THEN pu.amount END), 0) AS test
       FROM purchases pu JOIN offers o ON o.id = pu.offer_id WHERE pu.status = 'paid'
       GROUP BY o.product_id ORDER BY purchases DESC`,
    );
    // One row per offer shown to a user: pick products log a 'followups' decision, plans a 'plan' one.
    const offers = this.all<{ product: string; shown: number; bought: number; declined: number; expired: number; open: number }>(
      `SELECT o.product_id AS product, COUNT(*) AS shown, SUM(d.outcome = 'bought') AS bought, SUM(d.outcome = 'no') AS declined,
              SUM(d.outcome = 'expired') AS expired, SUM(d.outcome = 'pending') AS open
       FROM sale_decisions d JOIN offers o ON o.id = d.offer_id
       WHERE d.policy IN ('followups', 'plan') GROUP BY o.product_id ORDER BY shown DESC`,
    );
    const guarantees = this.one(`SELECT COUNT(*) AS offered, COALESCE(SUM(status = 'claimed'), 0) AS claimed FROM guarantees`);
    const repeat = this.one(
      `SELECT COUNT(*) AS n FROM (SELECT subscriber_id FROM purchases WHERE status = 'paid' GROUP BY subscriber_id HAVING COUNT(*) > 1)`,
    );
    return { byProduct, offers, guarantees: { offered: n(guarantees.offered), claimed: n(guarantees.claimed) }, repeatBuyers: n(repeat.n) };
  }

  picks() {
    const byProduct = this.all<{ product: string; won: number; lost: number; void: number; open: number }>(
      `SELECT product, SUM(status = 'won') AS won, SUM(status = 'lost') AS lost, SUM(status = 'void') AS void, SUM(status = 'open') AS open
       FROM publications GROUP BY product ORDER BY (product = 'free') DESC, product`,
    );
    const lastBatch = this.one(`SELECT id, source, published_at FROM batches WHERE published_at IS NOT NULL ORDER BY published_at DESC LIMIT 1`);
    const today = this.one(
      `SELECT SUM(status = 'won') AS won, SUM(status = 'lost') AS lost, SUM(status = 'void') AS void
       FROM publications WHERE resolved_at >= date('now')`,
    );
    const votes = this.one(
      `SELECT SUM(json_extract(data, '$.vote') = 'like') AS likes, SUM(json_extract(data, '$.vote') = 'dislike') AS skips
       FROM events WHERE type = 'pick.vote' AND created_at >= datetime('now', '-7 days')`,
    );
    return {
      byProduct,
      lastBatch: lastBatch.id ? { id: String(lastBatch.id), source: String(lastBatch.source), publishedAt: String(lastBatch.published_at) } : null,
      today: { won: n(today.won), lost: n(today.lost), void: n(today.void) },
      votes7d: { likes: n(votes.likes), skips: n(votes.skips) },
    };
  }

  /** How far users get: each step counts the users who reached it. */
  funnel() {
    const row = this.one(
      `SELECT
         (SELECT COUNT(*) FROM subscribers) AS joined,
         (SELECT COUNT(*) FROM subscribers WHERE language IS NOT NULL) AS choseLanguage,
         (SELECT COUNT(DISTINCT subscriber_id) FROM deliveries WHERE kind = 'pick' AND message_id IS NOT NULL) AS gotPick,
         (SELECT COUNT(DISTINCT d.subscriber_id) FROM deliveries d JOIN publications p ON p.id = d.publication_id
            WHERE d.kind = 'pick' AND d.message_id IS NOT NULL AND p.status = 'won') AS sawWin,
         (SELECT COUNT(DISTINCT subscriber_id) FROM sale_decisions WHERE policy = 'followups') AS offered,
         (SELECT COUNT(DISTINCT subscriber_id) FROM purchases WHERE status = 'paid') AS bought,
         (SELECT COUNT(*) FROM (SELECT subscriber_id FROM purchases WHERE status = 'paid' GROUP BY subscriber_id HAVING COUNT(*) > 1)) AS boughtAgain,
         (SELECT COUNT(DISTINCT subscriber_id) FROM subscriptions) AS premium,
         (SELECT COUNT(DISTINCT referred_by) FROM subscribers WHERE referred_by IS NOT NULL) AS inviters,
         (SELECT COUNT(*) FROM subscribers WHERE referred_by IS NOT NULL AND language IS NOT NULL) AS invited`,
    );
    return Object.fromEntries(Object.entries(row).map(([k, v]) => [k, n(v)])) as Record<
      'joined' | 'choseLanguage' | 'gotPick' | 'sawWin' | 'offered' | 'bought' | 'boughtAgain' | 'premium' | 'inviters' | 'invited',
      number
    >;
  }

  health() {
    const jobs = this.all<{ kind: string; status: string; n: number }>(
      `SELECT kind, status, COUNT(*) AS n FROM jobs WHERE status IN ('pending', 'failed') GROUP BY kind, status ORDER BY kind`,
    );
    const row = this.one(
      `SELECT
         (SELECT COUNT(*) FROM deliveries WHERE error IS NOT NULL AND sent_at >= datetime('now', '-1 day')) AS sendErrors24h,
         (SELECT COUNT(*) FROM deliveries WHERE message_id IS NOT NULL AND sent_at >= datetime('now', '-1 day')) AS sent24h,
         (SELECT COUNT(*) FROM followups WHERE status = 'pending') AS followupsPending,
         (SELECT COUNT(*) FROM subscribers WHERE blocked_at >= datetime('now', '-7 days')) AS blocked7d,
         (SELECT COUNT(*) FROM subscribers WHERE state IN ('warming', 'recovery')) AS waitingUsers,
         (SELECT COUNT(*) FROM events WHERE created_at >= datetime('now', '-1 day')) AS events24h,
         (SELECT COUNT(*) FROM media_cache) AS imagesCached`,
    );
    const lastError = this.one(`SELECT error, sent_at FROM deliveries WHERE error IS NOT NULL ORDER BY id DESC LIMIT 1`);
    return {
      jobs,
      sendErrors24h: n(row.sendErrors24h),
      sent24h: n(row.sent24h),
      followupsPending: n(row.followupsPending),
      blocked7d: n(row.blocked7d),
      waitingUsers: n(row.waitingUsers),
      events24h: n(row.events24h),
      imagesCached: n(row.imagesCached),
      lastError: lastError.error ? { error: String(lastError.error).slice(0, 140), at: String(lastError.sent_at) } : null,
    };
  }
}
