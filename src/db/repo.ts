import type { DB } from './index.js';
import { memberOrder } from '../core/selection.js';
import type { Pick } from '../engine/types.js';

export interface Subscriber {
  id: number;
  channel: string;
  external_id: string;
  username: string | null;
  language: string | null;
  /** 1 = blocked by an owner; /start does not bring them back. */
  banned: number;
  /** Username of the Telegram bot the member first started (only that bot can message them). */
  bot?: string | null;
  /** When an imported member was sent the activation promo. */
  activated_at?: string | null;
  /** The member's group (1 = sent first); everyone in a group gets the same picks of a batch. */
  grp?: number | null;
  /** Funnel stage 0–10 (see core/funnel.ts); null until first worked out. */
  stage?: number | null;
  status: 'active' | 'blocked';
  state: string;
  awaiting: string | null;
  ref_code: string | null;
  referred_by: number | null;
  referral_gifts: number;
  first_name: string | null;
  last_name: string | null;
  tg_language: string | null;
  /** Country as the member typed it (free text, not standardised yet). */
  country: string | null;
  /** The region button they tapped on the country question: eu | latam | usa | africa. */
  region: string | null;
  /** When the last offer was sent to them (ISO), or null. */
  offered_at: string | null;
  is_premium: number | null;
  source: string | null;
  last_seen_at: string | null;
  blocked_at: string | null;
  /** The day (UTC, YYYY-MM-DD) `free_today` counts, and the free picks sent to the member that day. */
  free_day: string | null;
  free_today: number;
  created_at: string;
}

export interface EventRow {
  id: number;
  subscriber_id: number | null;
  type: string;
  data: string;
  is_test: number;
  created_at: string;
}

export interface Checkout {
  id: number;
  provider: string;
  session_id: string;
  offer_id: number;
  subscriber_id: number;
  url: string;
  status: 'pending' | 'completed' | 'failed';
  created_at: string;
}

export interface Followup {
  id: number;
  subscriber_id: number;
  offer_id: number;
  step: number;
  kind: 'interest' | 'record' | 'expiring';
  due_at: string;
  status: 'pending' | 'sent' | 'cancelled';
}

export interface Subscription {
  id: number;
  subscriber_id: number;
  plan_id: string;
  starts_at: string;
  ends_at: string;
  amount: number;
  currency: string;
  provider: string;
  created_at: string;
  recurring_id: number | null;
}

export interface Recurring {
  id: number;
  subscriber_id: number;
  plan_id: string;
  offer_id: number;
  provider: string;
  session_id: string;
  checkout_url: string | null;
  status: 'pending' | 'active' | 'past_due' | 'canceled' | 'suspended';
  renews: number;
  current_period_end: string | null;
  failed_payments: number;
  cancel_reason: string | null;
  canceled_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface Job {
  id: number;
  kind: string;
  subscriber_id: number;
  payload: string;
  due_at: string;
  status: 'pending' | 'done' | 'failed' | 'cancelled';
  attempts: number;
}

export interface ImportedMember {
  externalId: string;
  username: string | null;
  firstName: string | null;
  lastName: string | null;
  joinedAt: string | null; // 'YYYY-MM-DD HH:MM:SS'
  lastSeenAt: string | null;
}

export interface TicketForReview {
  id: number;
  created_at: string;
  category: string;
  text: string;
  has_media: number;
  status: 'open' | 'answered' | 'closed';
  answer: string | null;
  answered_by: string | null;
  answered_at: string | null;
  member_id: number;
  external_id: string | null;
  bot: string | null;
  language: string | null;
  member_since: string | null;
  purchases: number;
  premium: number;
}

export interface SupportTicket {
  id: number;
  subscriber_id: number;
  category: string;
  text: string;
  has_media: number;
  status: 'open' | 'answered' | 'closed';
  answer: string | null;
  answered_at: string | null;
  created_at: string;
  draft: string | null;
  draft_escalate: string | null;
  answered_by: string | null;
}

/** A buyer's opinion of a paid pick (see the feedback table). */
export interface Feedback {
  id: number;
  subscriber_id: number;
  publication_id: number;
  product: string;
  result: string;
  stars: number | null;
  text: string | null;
  asked_at: string;
  rated_at: string | null;
}

export interface Testimonial {
  id: number;
  subscriber_id: number;
  publication_id: number | null;
  author: string;
  text: string;
  consent: number;
  approved: number;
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
  product: string;
  /** all = every subscriber · premium = Premium subscribers only · direct = chosen users. */
  audience: 'all' | 'premium' | 'direct';
}

export interface Offer {
  id: number;
  product_id: string;
  price: number;
  currency: string;
  cap: number;
  deadline: string;
  reason: 'streak' | 'after_win' | 'subscription';
  created_at: string;
}

export interface Delivery {
  id: number;
  publication_id: number | null;
  subscriber_id: number;
  kind: 'pick' | 'result' | 'summary' | 'offer' | 'text';
  message_id: number | null;
  /** The member's funnel stage when this was sent. */
  stage?: number | null;
}

const DEST = 'telegram_bot';

/** One member's picks of one batch that are still owed to them (see Repo.owedPicks). */
type MemberBatch = { sid: number; grp: number | null; batch: string; pids: number[] };

export class Repo {
  /** Events logged while this is true are flagged as test data (kept out of learning and reports). */
  testMode = false;

  constructor(private readonly db: DB) {
    // One compiled statement per SQL text, reused: with tens of thousands of members the same few
    // queries run hundreds of thousands of times, and compiling each time costs more than running it.
    const prepare = db.prepare.bind(db);
    const cache = new Map<string, ReturnType<typeof prepare>>();
    db.prepare = ((sql: string) => {
      let statement = cache.get(sql);
      if (!statement) cache.set(sql, (statement = prepare(sql)));
      return statement;
    }) as typeof db.prepare;
  }

  // Event log and profile ------------------------------------------------------------

  /** Appends one event. Never throws: logging must not break a send or a sale. */
  logEvent(subscriberId: number | null, type: string, data: object = {}): void {
    try {
      this.db
        .prepare(`INSERT INTO events (subscriber_id, type, data, is_test) VALUES (?, ?, ?, ?)`)
        .run(subscriberId, type, JSON.stringify(data), this.testMode ? 1 : 0);
    } catch (e) {
      console.error('event log failed', type, e instanceof Error ? e.message : e);
    }
  }

  /** Updates who the user is (from Telegram) and when they were last active. */
  touchSubscriber(id: number, p: { firstName?: string; lastName?: string; username?: string; tgLanguage?: string; isPremium?: boolean }): void {
    this.db
      .prepare(
        `UPDATE subscribers SET first_name = ?, last_name = ?, username = COALESCE(?, username), tg_language = ?,
           is_premium = ?, last_seen_at = datetime('now') WHERE id = ?`,
      )
      .run(p.firstName ?? null, p.lastName ?? null, p.username ?? null, p.tgLanguage ?? null, p.isPremium ? 1 : 0, id);
  }

  /** Where the user came from; set once. */
  // Funnel -----------------------------------------------------------------------------

  /**
   * What places each member in the funnel, read in a few passes over the whole database
   * (never one query per member): bets they said they placed and how many of those won,
   * purchases, paid Premium, and the results of their paid picks (newest first).
   */
  funnelFacts(now = new Date()): {
    members: Array<{ id: number; status: string; language: string | null; stage: number | null }>;
    bets: Map<number, { bets: number; wins: number }>;
    wonToo: Set<number>;
    purchases: Map<number, number>;
    premium: Set<number>;
    paidResults: Map<number, string[]>;
  } {
    const members = this.db.prepare(`SELECT id, status, language, stage FROM subscribers WHERE channel = ?`).all(DEST) as Array<{ id: number; status: string; language: string | null; stage: number | null }>;
    // "👍 La juego" under a pick (the member's last tap on each pick counts: they can change their mind),
    // or a tap on the pick's bookmaker button.
    const bets = new Map<number, { bets: number; wins: number }>();
    for (const r of this.db
      .prepare(
        `SELECT v.sid AS sid, COUNT(*) AS bets, COALESCE(SUM(p.status = 'won'), 0) AS wins
           FROM (SELECT sid, pick FROM (SELECT e.subscriber_id AS sid, json_extract(e.data, '$.pickId') AS pick, json_extract(e.data, '$.vote') AS vote, MAX(e.id) AS last
                                          FROM events e WHERE e.type = 'pick.vote' AND e.subscriber_id IS NOT NULL GROUP BY e.subscriber_id, pick)
                  WHERE vote = 'like'
                 UNION -- a tap on the bookmaker button of a pick is also a bet on it
                 SELECT e.subscriber_id, json_extract(e.data, '$.pickId') FROM events e
                  WHERE e.type = 'link.click' AND json_extract(e.data, '$.kind') = 'pick_operator'
                    AND e.subscriber_id IS NOT NULL AND json_extract(e.data, '$.pickId') IS NOT NULL) v
           LEFT JOIN publications p ON p.pick_id = v.pick AND p.destination = ?
          GROUP BY v.sid`,
      )
      .all(DEST) as Array<{ sid: number; bets: number; wins: number }>)
      bets.set(r.sid, { bets: r.bets, wins: r.wins });
    const wonToo = new Set((this.db.prepare(`SELECT DISTINCT subscriber_id AS sid FROM events WHERE type IN ('pick.won_too', 'bet.confirmed') AND subscriber_id IS NOT NULL`).all() as Array<{ sid: number }>).map((r) => r.sid));
    // One-off products, plus every paid Premium period (a granted one, amount 0, is not a purchase).
    const purchases = new Map<number, number>();
    for (const r of this.db.prepare(`SELECT subscriber_id AS sid, COUNT(*) AS n FROM purchases WHERE status = 'paid' GROUP BY subscriber_id`).all() as Array<{ sid: number; n: number }>) purchases.set(r.sid, r.n);
    const premium = new Set<number>();
    for (const r of this.db.prepare(`SELECT subscriber_id AS sid, COUNT(*) AS n, MAX(ends_at) AS until FROM subscriptions WHERE amount > 0 GROUP BY subscriber_id`).all() as Array<{ sid: number; n: number; until: string }>) {
      purchases.set(r.sid, (purchases.get(r.sid) ?? 0) + r.n);
      if (r.until > now.toISOString()) premium.add(r.sid);
    }
    const paidResults = new Map<number, string[]>();
    for (const r of this.db
      .prepare(
        `SELECT d.subscriber_id AS sid, p.status AS status
           FROM publications p JOIN deliveries d ON d.publication_id = p.id AND d.kind = 'pick' AND d.message_id IS NOT NULL
          WHERE p.product != 'free' AND p.status IN ('won', 'lost')
          ORDER BY d.subscriber_id, p.resolved_at DESC, p.id DESC`,
      )
      .all() as Array<{ sid: number; status: string }>) {
      const list = paidResults.get(r.sid);
      if (list) list.push(r.status);
      else paidResults.set(r.sid, [r.status]);
    }
    return { members, bets, wonToo, purchases, premium, paidResults };
  }

  /** Stores the members whose stage changed, counts each move (from → to) for the day, and logs it per member. */
  applyStages(changes: Array<{ id: number; from: number | null; to: number }>, day: string): void {
    if (changes.length === 0) return;
    const set = this.db.prepare(`UPDATE subscribers SET stage = ? WHERE id = ?`);
    const move = this.db.prepare(
      `INSERT INTO funnel_moves (day, from_stage, to_stage, n) VALUES (?, ?, ?, ?)
       ON CONFLICT (day, from_stage, to_stage) DO UPDATE SET n = n + excluded.n`,
    );
    const moves = new Map<string, number>();
    this.db.exec('BEGIN');
    try {
      for (const c of changes) {
        set.run(c.to, c.id);
        if (c.from === null) continue; // the first placement is not a move
        moves.set(`${c.from}>${c.to}`, (moves.get(`${c.from}>${c.to}`) ?? 0) + 1);
        // A move inside the funnel is also kept per member, with its time: what the sales agent learns from.
        if (c.from >= 1) this.logEvent(c.id, 'funnel.moved', { from: c.from, to: c.to });
      }
      for (const [k, n] of moves) {
        const [from, to] = k.split('>').map(Number);
        move.run(day, from!, to!, n);
      }
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  /**
   * The funnel day by day, worked back from today's stages and the moves counted each day:
   * how many members were in each stage from 2 (placing free bets) up at the end of each day (UTC).
   * Members who later left the bot stay in the stage they reached. Stages 0 and 1 are not given:
   * new members enter them without a counted move, so they cannot be worked back.
   * A new member who bets in their first minutes is placed straight into stage 2 or higher, which
   * is not a counted move either: those are taken out on the day the member joined. The stage they
   * entered at is the `from` of their first recorded move, or their stage now if they never moved.
   */
  funnelHistory(days: number, now = new Date()): Array<{ day: string; stages: Array<number | null> }> {
    const cur: Array<number | null> = [null, null, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (const r of this.db.prepare(`SELECT stage, COUNT(*) AS n FROM subscribers WHERE stage >= 2 GROUP BY stage`).all() as Array<{ stage: number; n: number }>)
      if (r.stage < cur.length) cur[r.stage] = r.n;
    const moves = this.db.prepare(`SELECT day, from_stage AS "from", to_stage AS "to", n FROM funnel_moves`).all() as Array<{ day: string; from: number; to: number; n: number }>;
    const byDay = new Map<string, Array<{ from: number; to: number; n: number }>>();
    for (const m of moves) byDay.set(m.day, [...(byDay.get(m.day) ?? []), m]);
    const first = moves.reduce((a, m) => (m.day < a ? m.day : a), now.toISOString().slice(0, 10));
    const direct = this.db
      .prepare(
        `SELECT day, entry, COUNT(*) AS n FROM (
           SELECT date(s.created_at) AS day,
                  COALESCE((SELECT json_extract(e.data, '$.from') FROM events e WHERE e.subscriber_id = s.id AND e.type = 'funnel.moved' ORDER BY e.id LIMIT 1), s.stage) AS entry
             FROM subscribers s WHERE s.stage >= 2)
          WHERE entry >= 2 GROUP BY day, entry`,
      )
      .all() as Array<{ day: string; entry: number; n: number }>;
    const out: Array<{ day: string; stages: Array<number | null> }> = [];
    for (let t = now.getTime(), i = 0; i < days; t -= 86_400_000, i++) {
      const day = new Date(t).toISOString().slice(0, 10);
      if (day < first) break;
      out.push({ day, stages: [...cur] });
      for (const m of byDay.get(day) ?? []) {
        if (m.to >= 2) cur[m.to] = (cur[m.to] ?? 0) - m.n;
        if (m.from >= 2) cur[m.from] = (cur[m.from] ?? 0) + m.n;
      }
      for (const d of direct) if (d.day === day && d.entry < cur.length) cur[d.entry] = (cur[d.entry] ?? 0) - d.n;
    }
    return out.reverse();
  }

  /**
   * Every real sale with what the member was sent around it: the offer, its reminders, the paid
   * picks delivered after paying, and what the member was sent and did in the day before paying.
   * No names, usernames or Telegram ids, and nothing the member wrote except the feedback they
   * were asked for after the pick settled.
   */
  salesDetail(): Array<Record<string, unknown>> {
    const pick = (snapshot: string) => {
      const p = JSON.parse(snapshot) as Pick;
      const one = (x: Pick) => ({ league: x.league, match: `${x.homeTeam} - ${x.awayTeam}`, market: x.market, selection: x.selection, odds: x.odds, kickoffAt: x.kickoffAt });
      return { ...one(p), ...(p.legs?.length ? { legs: p.legs.map(one) } : {}) };
    };
    const purchases = this.db
      .prepare(
        `SELECT pu.id, pu.subscriber_id AS sid, pu.offer_id AS offerId, pu.provider, pu.amount, pu.currency, pu.status, pu.created_at AS at,
                o.product_id AS product, o.price, o.reason, o.created_at AS offerAt, o.deadline, o.cap,
                s.language, s.source, s.stage, s.created_at AS joinedAt, s.status AS memberStatus
           FROM purchases pu JOIN offers o ON o.id = pu.offer_id JOIN subscribers s ON s.id = pu.subscriber_id
          WHERE pu.provider != 'simulated' ORDER BY pu.id`,
      )
      .all() as Array<Record<string, any>>;
    return purchases.map(({ sid, ...p }) => {
      const sent = (where: string, ...params: Array<string | number>) =>
        (
          this.db
            .prepare(
              `SELECT d.kind, d.sent_at AS at, d.error, pb.product, pb.status, pb.score, pb.resolved_at AS resolvedAt, pb.snapshot
                 FROM deliveries d JOIN publications pb ON pb.id = d.publication_id WHERE d.subscriber_id = ? AND ${where} ORDER BY d.id`,
            )
            .all(sid, ...params) as Array<Record<string, any>>
        ).map(({ snapshot, ...d }) => ({ ...d, pick: pick(snapshot) }));
      const dayBefore = `datetime(?, '-1 day')`;
      return {
        ...p,
        shown: this.db.prepare(`SELECT arm AS playbook, outcome, created_at AS at, outcome_at AS outcomeAt FROM sale_decisions WHERE subscriber_id = ? AND offer_id = ? ORDER BY id`).all(sid, p.offerId),
        followups: this.db.prepare(`SELECT step, kind, due_at AS dueAt, status FROM followups WHERE subscriber_id = ? AND offer_id = ? ORDER BY step`).all(sid, p.offerId),
        // What the buyer thought of what they bought: written for the owners, so it is shown here.
        feedback: this.db
          .prepare(`SELECT product, result, stars, text, asked_at AS askedAt, rated_at AS ratedAt FROM feedback WHERE subscriber_id = ? AND asked_at >= ? ORDER BY id`)
          .all(sid, p.at),
        paidPicks: sent(`pb.product != 'free' AND d.sent_at >= ?`, p.at),
        sentBefore: sent(`d.sent_at >= ${dayBefore} AND d.sent_at < ?`, p.at, p.at),
        eventsBefore: (
          this.db
            .prepare(
              `SELECT type, created_at AS at, data FROM events WHERE subscriber_id = ? AND created_at >= ${dayBefore} AND created_at <= datetime(?, '+10 minutes')
                  AND type NOT IN ('user.message', 'reply.free_text') ORDER BY id`,
            )
            .all(sid, p.at, p.at) as Array<{ type: string; at: string; data: string }>
        ).map((e) => {
          // What the member typed (command arguments, a country name) stays in the bot.
          const { args: _args, country: _country, text: _text, ...data } = JSON.parse(e.data) as Record<string, unknown>;
          return { type: e.type, at: e.at, data };
        }),
      };
    });
  }

  /** Moves between stages on the days from `sinceDay` (YYYY-MM-DD) on, added up. */
  funnelMoves(sinceDay: string): Array<{ from: number; to: number; n: number }> {
    const rows = this.db
      .prepare(`SELECT from_stage AS "from", to_stage AS "to", SUM(n) AS n FROM funnel_moves WHERE day >= ? GROUP BY from_stage, to_stage ORDER BY from_stage, to_stage`)
      .all(sinceDay) as Array<{ from: number; to: number; n: number }>;
    return rows.map((r) => ({ from: r.from, to: r.to, n: r.n }));
  }

  /**
   * What members did since `since` (UTC): how many did anything at all, and how many used each
   * button, command or wrote. Members, not taps: someone who taps three times counts once.
   * Link buttons (Metrika, bookmakers) are not here: Telegram does not tell a bot about them.
   */
  activity(since: Date): {
    activated: number;
    activatedSince: number;
    interacted: number;
    buttons: Array<{ label: string; members: number; taps: number }>;
    /** Taps on link buttons, by kind (only counted when links go through the bot: LINK_BASE_URL). */
    links: Array<{ kind: string; members: number; taps: number }>;
    commands: Array<{ command: string; members: number }>;
    wrote: number;
    blockedSince: number;
  } {
    const at = since.toISOString().slice(0, 19).replace('T', ' ');
    const one = (sql: string, ...params: Array<string | number>) => (this.db.prepare(sql).get(...params) as { n: number }).n ?? 0;
    const buttons = this.db
      .prepare(
        `SELECT label, COUNT(DISTINCT sid) AS members, COUNT(*) AS taps FROM (
           SELECT subscriber_id AS sid,
                  CASE WHEN d LIKE 'pick:like:%' THEN 'like' WHEN d LIKE 'pick:dislike:%' THEN 'skip'
                       WHEN d = 'act:lang' THEN 'change_language' WHEN d LIKE 'lang:%' THEN 'language'
                       WHEN d LIKE 'won:%' THEN 'won_too' WHEN d LIKE 'share:%' THEN 'share'
                       WHEN d LIKE 'bet:yes' THEN 'played_yes' WHEN d LIKE 'bet:no' THEN 'played_no'
                       WHEN d LIKE 'interest:%' THEN 'interest' WHEN d LIKE 'guar:%' THEN 'guarantee'
                       WHEN d LIKE 'country:%' THEN 'country' ELSE 'other' END AS label
             FROM (SELECT subscriber_id, json_extract(data, '$.data') AS d FROM events
                    WHERE type = 'user.tap' AND created_at >= ? AND subscriber_id IS NOT NULL))
          GROUP BY label ORDER BY members DESC`,
      )
      .all(at) as Array<{ label: string; members: number; taps: number }>;
    const commands = this.db
      .prepare(
        `SELECT json_extract(data, '$.command') AS command, COUNT(DISTINCT subscriber_id) AS members FROM events
          WHERE type = 'user.command' AND created_at >= ? AND subscriber_id IS NOT NULL GROUP BY command ORDER BY members DESC LIMIT 12`,
      )
      .all(at) as Array<{ command: string; members: number }>;
    const links = this.db
      .prepare(
        `SELECT json_extract(data, '$.kind') AS kind, COUNT(DISTINCT subscriber_id) AS members, COUNT(*) AS taps FROM events
          WHERE type = 'link.click' AND created_at >= ? AND subscriber_id IS NOT NULL GROUP BY kind ORDER BY members DESC`,
      )
      .all(at) as Array<{ kind: string; members: number; taps: number }>;
    return {
      links: links.map((x) => ({ kind: x.kind, members: x.members, taps: x.taps })),
      activated: one(`SELECT COUNT(*) AS n FROM subscribers WHERE activated_at IS NOT NULL`),
      activatedSince: one(`SELECT COUNT(*) AS n FROM subscribers WHERE activated_at >= ?`, at),
      interacted: one(`SELECT COUNT(DISTINCT subscriber_id) AS n FROM events WHERE type IN ('user.tap', 'user.command', 'user.message', 'link.click') AND created_at >= ? AND subscriber_id IS NOT NULL`, at),
      buttons: buttons.map((b) => ({ label: b.label, members: b.members, taps: b.taps })),
      commands: commands.map((c) => ({ command: c.command, members: c.members })),
      wrote: one(`SELECT COUNT(DISTINCT subscriber_id) AS n FROM events WHERE type = 'user.message' AND created_at >= ? AND subscriber_id IS NOT NULL`, at),
      blockedSince: one(`SELECT COUNT(*) AS n FROM subscribers WHERE status = 'blocked' AND blocked_at >= ?`, at),
    };
  }

  /**
   * Members by campaign tag (the `start` value of the link they came through) for tags that begin
   * with `prefix`: how many started the bot through it, and what became of them. Numbers only.
   * `returning` are members who were already here and opened the bot again through the link.
   */
  sources(prefix: string): Array<{ tag: string; started: number; brandNew: number; language: number; blocked: number; cameBack: number; returning: number }> {
    const rows = this.db
      .prepare(
        `WITH j AS (
           SELECT subscriber_id AS sid, json_extract(data, '$.payload') AS tag, MIN(created_at) AS at FROM events
            WHERE type = 'user.joined' AND subscriber_id IS NOT NULL AND substr(json_extract(data, '$.payload'), 1, length(?)) = ?
            GROUP BY subscriber_id)
         SELECT j.tag AS tag, COUNT(*) AS started,
                SUM(s.source = j.tag) AS brandNew,
                SUM(s.language IS NOT NULL) AS language,
                SUM(s.status = 'blocked') AS blocked,
                SUM(EXISTS (SELECT 1 FROM events e WHERE e.subscriber_id = j.sid AND e.type IN ('user.tap', 'user.command', 'user.message', 'link.click')
                             AND e.created_at >= datetime(j.at, '+1 day'))) AS cameBack
           FROM j JOIN subscribers s ON s.id = j.sid GROUP BY j.tag`,
      )
      .all(prefix, prefix) as Array<{ tag: string; started: number; brandNew: number; language: number; blocked: number; cameBack: number }>;
    const again = this.db
      .prepare(
        `SELECT json_extract(c.data, '$.args') AS tag, COUNT(DISTINCT c.subscriber_id) AS n FROM events c
          WHERE c.type = 'user.command' AND c.subscriber_id IS NOT NULL AND json_extract(c.data, '$.command') = 'start'
            AND substr(json_extract(c.data, '$.args'), 1, length(?)) = ?
            AND NOT EXISTS (SELECT 1 FROM events j WHERE j.subscriber_id = c.subscriber_id AND j.type = 'user.joined'
                             AND json_extract(j.data, '$.payload') = json_extract(c.data, '$.args'))
          GROUP BY tag`,
      )
      .all(prefix, prefix) as Array<{ tag: string; n: number }>;
    const byTag = new Map(rows.map((r) => [r.tag, { ...r, returning: 0 }]));
    for (const a of again) {
      const row = byTag.get(a.tag) ?? { tag: a.tag, started: 0, brandNew: 0, language: 0, blocked: 0, cameBack: 0, returning: 0 };
      row.returning = a.n;
      byTag.set(a.tag, row);
    }
    return [...byTag.values()].sort((a, b) => b.started - a.started || a.tag.localeCompare(b.tag));
  }

  /**
   * How the system performed since `since`: every wave and broadcast (how many, how long, how many
   * failed), and the sends that failed, by reason.
   */
  systemRuns(since: Date, limit = 50): { runs: Array<{ at: string; type: string; data: Record<string, unknown> }>; failedSends: Array<{ reason: string; n: number }> } {
    const at = since.toISOString().slice(0, 19).replace('T', ' ');
    const runs = this.db
      .prepare(`SELECT created_at, type, data FROM events WHERE type IN ('system.wave', 'system.broadcast') AND created_at >= ? ORDER BY id DESC LIMIT ?`)
      .all(at, limit) as Array<{ created_at: string; type: string; data: string }>;
    const failed = this.db
      .prepare(`SELECT substr(json_extract(data, '$.error'), 1, 60) AS reason, COUNT(*) AS n FROM events WHERE type = 'send.failed' AND created_at >= ? GROUP BY reason ORDER BY n DESC LIMIT 10`)
      .all(at) as Array<{ reason: string | null; n: number }>;
    return {
      runs: runs.map((r) => ({ at: r.created_at, type: r.type, data: JSON.parse(r.data) as Record<string, unknown> })),
      failedSends: failed.map((f) => ({ reason: f.reason ?? 'unknown', n: f.n })),
    };
  }

  // Groups -----------------------------------------------------------------------------

  /**
   * Splits the active members into groups of `size` by priority: Premium first, then buyers,
   * then the most recently active. Group 1 is sent first. Returns the number of groups.
   * Run when a new batch arrives, so the groups reflect who bought and who was active since.
   */
  regroup(size: number, now = new Date()): number {
    const ids = this.db
      .prepare(
        `SELECT s.id FROM subscribers s
          WHERE s.channel = ? AND s.status = 'active' AND s.language IS NOT NULL
          ORDER BY EXISTS (SELECT 1 FROM subscriptions u WHERE u.subscriber_id = s.id AND u.ends_at > ?) DESC,
                   EXISTS (SELECT 1 FROM purchases p WHERE p.subscriber_id = s.id AND p.status = 'paid') DESC,
                   COALESCE(s.last_seen_at, s.created_at) DESC, s.id`,
      )
      .all(DEST, now.toISOString()) as Array<{ id: number }>;
    const set = this.db.prepare(`UPDATE subscribers SET grp = ? WHERE id = ? AND grp IS NOT ?`);
    this.db.exec('BEGIN');
    try {
      ids.forEach((r, i) => {
        const g = Math.floor(i / size) + 1;
        set.run(g, r.id, g);
      });
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    return Math.ceil(ids.length / size);
  }

  /** The picks a group was given for a batch (publication ids, in the order they were given). */
  groupPicks(batchId: string, grp: number): number[] {
    return (this.db.prepare(`SELECT publication_id AS id FROM group_picks WHERE batch_id = ? AND grp = ? ORDER BY position`).all(batchId, grp) as Array<{ id: number }>).map((r) => r.id);
  }

  addGroupPick(batchId: string, grp: number, publicationId: number, position: number): void {
    this.db.prepare(`INSERT OR IGNORE INTO group_picks (batch_id, grp, publication_id, position) VALUES (?, ?, ?, ?)`).run(batchId, grp, publicationId, position);
  }

  /** Every group: how many members it has, and the record of the picks it was given in the last `days`. */
  groupOverview(days = 7): Array<{ grp: number; members: number; won: number; lost: number; void: number; open: number; streak: number }> {
    const sizes = this.db
      .prepare(`SELECT grp, COUNT(*) AS members FROM subscribers WHERE channel = ? AND status = 'active' AND language IS NOT NULL AND grp IS NOT NULL GROUP BY grp ORDER BY grp`)
      .all(DEST) as Array<{ grp: number; members: number }>;
    const records = this.db
      .prepare(
        `SELECT g.grp, SUM(p.status = 'won') AS won, SUM(p.status = 'lost') AS lost, SUM(p.status = 'void') AS void, SUM(p.status = 'open') AS open
           FROM group_picks g JOIN publications p ON p.id = g.publication_id
          WHERE g.created_at > datetime('now', ?) GROUP BY g.grp`,
      )
      .all(`-${days} days`) as Array<{ grp: number; won: number; lost: number; void: number; open: number }>;
    const byGroup = new Map(records.map((r) => [r.grp, r]));
    // The streak: how many of the group's latest settled picks in a row ended the same way
    // (+3 = three wins in a row, -2 = two losses in a row). Voids neither count nor break it.
    const settled = this.db
      .prepare(
        `SELECT g.grp, p.status FROM group_picks g JOIN publications p ON p.id = g.publication_id
          WHERE g.created_at > datetime('now', ?) AND p.status IN ('won', 'lost')
          ORDER BY g.grp, p.resolved_at DESC, p.id DESC`,
      )
      .all(`-${days} days`) as Array<{ grp: number; status: 'won' | 'lost' }>;
    const streaks = new Map<number, { status: string; n: number; done: boolean }>();
    for (const r of settled) {
      const s = streaks.get(r.grp);
      if (!s) streaks.set(r.grp, { status: r.status, n: 1, done: false });
      else if (!s.done && s.status === r.status) s.n++;
      else s.done = true;
    }
    return sizes.map((s) => {
      const r = byGroup.get(s.grp);
      const k = streaks.get(s.grp);
      return { grp: s.grp, members: s.members, won: r?.won ?? 0, lost: r?.lost ?? 0, void: r?.void ?? 0, open: r?.open ?? 0, streak: k ? (k.status === 'won' ? k.n : -k.n) : 0 };
    });
  }

  // Activation of imported members ----------------------------------------------------

  /**
   * Imported members of `bot` still waiting for the activation promo: never pressed Start here
   * (no language, no user.joined), not activated, not blocked. Most recently active first.
   * `days` keeps those seen in the last N days (ManyChat's last interaction); null = everyone.
   */
  pendingActivation(bot: string, days: number | null, limit = 1_000_000, now = new Date()): Array<{ id: number }> {
    const since = days === null ? '0000' : new Date(now.getTime() - days * 86_400_000).toISOString().replace('T', ' ').slice(0, 19);
    return this.db
      .prepare(
        `SELECT s.id FROM subscribers s
          WHERE s.channel = ? AND s.bot = ? AND s.language IS NULL AND s.activated_at IS NULL
            AND s.status = 'active' AND s.banned = 0 AND COALESCE(s.last_seen_at, s.created_at) >= ?
            AND NOT EXISTS (SELECT 1 FROM events e WHERE e.subscriber_id = s.id AND e.type = 'user.joined')
          ORDER BY COALESCE(s.last_seen_at, s.created_at) DESC LIMIT ?`,
      )
      .all(DEST, bot.toLowerCase(), since, limit) as unknown as Array<{ id: number }>;
  }

  /** How many are waiting, by how recently ManyChat saw them: 30, 90, 365 days and everyone. */
  activationCounts(bot: string, now = new Date()): { d30: number; d90: number; d365: number; all: number; activated: number } {
    const ago = (d: number) => new Date(now.getTime() - d * 86_400_000).toISOString().replace('T', ' ').slice(0, 19);
    const row = this.db
      .prepare(
        `SELECT SUM(seen >= ?) AS d30, SUM(seen >= ?) AS d90, SUM(seen >= ?) AS d365, COUNT(*) AS "all"
           FROM (SELECT COALESCE(s.last_seen_at, s.created_at) AS seen FROM subscribers s
                  WHERE s.channel = ? AND s.bot = ? AND s.language IS NULL AND s.activated_at IS NULL
                    AND s.status = 'active' AND s.banned = 0
                    AND NOT EXISTS (SELECT 1 FROM events e WHERE e.subscriber_id = s.id AND e.type = 'user.joined'))`,
      )
      .get(ago(30), ago(90), ago(365), DEST, bot.toLowerCase()) as Record<string, number | null>;
    const activated = (this.db.prepare(`SELECT COUNT(*) AS n FROM subscribers WHERE bot = ? AND activated_at IS NOT NULL`).get(bot.toLowerCase()) as { n: number }).n;
    return { d30: row.d30 ?? 0, d90: row.d90 ?? 0, d365: row.d365 ?? 0, all: row.all ?? 0, activated };
  }

  /** Marks the member as activated now; `false` clears it (the promo could not be sent, try again later). */
  setActivated(id: number, on = true): void {
    this.db.prepare(`UPDATE subscribers SET activated_at = CASE WHEN ? THEN datetime('now') ELSE NULL END WHERE id = ?`).run(on ? 1 : 0, id);
  }

  /** Records the bot (username) the member first started. Set once: later bots never overwrite it. */
  setBot(id: number, bot: string): void {
    this.db.prepare(`UPDATE subscribers SET bot = ? WHERE id = ? AND bot IS NULL`).run(bot.toLowerCase(), id);
  }

  setSource(id: number, source: string): void {
    this.db.prepare(`UPDATE subscribers SET source = ? WHERE id = ? AND source IS NULL`).run(source.slice(0, 64), id);
  }

  /** True when the member already has an event of this type whose data field equals `value`. */
  /** This member has at least one event of this type. */
  hasEventType(subscriberId: number, type: string): boolean {
    return !!this.db.prepare(`SELECT 1 FROM events WHERE subscriber_id = ? AND type = ? LIMIT 1`).get(subscriberId, type);
  }

  hasEvent(subscriberId: number, type: string, field: string, value: string): boolean {
    return !!this.db
      .prepare(`SELECT 1 FROM events WHERE subscriber_id = ? AND type = ? AND json_extract(data, '$.' || ?) = ? LIMIT 1`)
      .get(subscriberId, type, field, value);
  }

  /** Members who chose a language themselves in the last `days` but were never welcomed (not the imported ones: their promo was their welcome). */
  unwelcomed(days: number): Subscriber[] {
    return this.db
      .prepare(
        `SELECT s.* FROM subscribers s
          WHERE s.channel = ? AND s.status = 'active' AND s.banned = 0 AND s.language IS NOT NULL AND s.activated_at IS NULL
            AND EXISTS (SELECT 1 FROM events e WHERE e.subscriber_id = s.id AND e.type = 'user.language' AND e.created_at >= datetime('now', ?))
            AND NOT EXISTS (SELECT 1 FROM events e WHERE e.subscriber_id = s.id AND e.type = 'user.welcomed')`,
      )
      .all(DEST, `-${days} days`) as unknown as Subscriber[];
  }

  /** True when the member has ever shown they bet: "La juego" on a pick, "I won too", "yes, I played them", or a tap on the bookmaker button of a pick. */
  hasBet(subscriberId: number): boolean {
    return !!this.db
      .prepare(
        `SELECT 1 FROM events WHERE subscriber_id = ?
            AND (type IN ('pick.won_too', 'bet.confirmed')
                 OR (type = 'pick.vote' AND json_extract(data, '$.vote') = 'like')
                 OR (type = 'link.click' AND json_extract(data, '$.kind') = 'pick_operator')) LIMIT 1`,
      )
      .get(subscriberId);
  }

  /** True when the member has an event of this type since `since`. */
  hasEventSince(subscriberId: number, type: string, since: Date): boolean {
    return !!this.db
      .prepare(`SELECT 1 FROM events WHERE subscriber_id = ? AND type = ? AND created_at >= ? LIMIT 1`)
      .get(subscriberId, type, since.toISOString().slice(0, 19).replace('T', ' '));
  }

  userEvents(subscriberId: number, limit = 5000): EventRow[] {
    return this.db
      .prepare(`SELECT * FROM events WHERE subscriber_id = ? ORDER BY id DESC LIMIT ?`)
      .all(subscriberId, limit) as unknown as EventRow[];
  }

  allSubscribers(): Subscriber[] {
    return this.db.prepare(`SELECT * FROM subscribers ORDER BY COALESCE(last_seen_at, created_at) DESC`).all() as unknown as Subscriber[];
  }

  findSubscriber(q: string): Subscriber | undefined {
    const name = q.replace(/^@/, '');
    return this.db
      .prepare(`SELECT * FROM subscribers WHERE id = ? OR external_id = ? OR lower(username) = lower(?) LIMIT 1`)
      .get(Number(q) || -1, q, name) as Subscriber | undefined;
  }

  /** Everything this user received (any product, any status), newest first. */
  userPublications(subscriberId: number): Publication[] {
    return this.db
      .prepare(
        `SELECT p.* FROM publications p
         WHERE EXISTS (SELECT 1 FROM deliveries d WHERE d.publication_id = p.id AND d.subscriber_id = ?
                       AND d.kind = 'pick' AND d.message_id IS NOT NULL)
         ORDER BY p.id DESC`,
      )
      .all(subscriberId) as unknown as Publication[];
  }

  userPurchases(subscriberId: number): Array<{ product_id: string; amount: number; currency: string; provider: string; created_at: string }> {
    return this.db
      .prepare(
        `SELECT o.product_id, pu.amount, pu.currency, pu.provider, pu.created_at FROM purchases pu JOIN offers o ON o.id = pu.offer_id
         WHERE pu.subscriber_id = ? AND pu.status = 'paid' ORDER BY pu.id`,
      )
      .all(subscriberId) as unknown as Array<{ product_id: string; amount: number; currency: string; provider: string; created_at: string }>;
  }

  /** Offers shown to this user and how each ended. */
  userOffers(subscriberId: number): Array<{ offer_id: number; product_id: string; outcome: string; created_at: string }> {
    return this.db
      .prepare(
        `SELECT d.offer_id, o.product_id, d.outcome, d.created_at FROM sale_decisions d JOIN offers o ON o.id = d.offer_id
         WHERE d.subscriber_id = ? AND d.policy = 'followups' ORDER BY d.id`,
      )
      .all(subscriberId) as unknown as Array<{ offer_id: number; product_id: string; outcome: string; created_at: string }>;
  }

  userGuarantees(subscriberId: number): { offered: number; claimed: number } {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS offered, COALESCE(SUM(status = 'claimed'), 0) AS claimed FROM guarantees WHERE subscriber_id = ?`)
      .get(subscriberId) as { offered: number; claimed: number };
    return { offered: row.offered, claimed: row.claimed };
  }

  // Subscribers -------------------------------------------------------------

  /**
   * Adds members who started a Telegram bot elsewhere (a ManyChat export), in one transaction,
   * labelled with that bot (`bot`: its username), since only that bot can message them.
   * They get no language, so nothing is sent to them until they press Start and choose one.
   * Members already here are left untouched. Returns how many were added.
   */
  importMembers(rows: ImportedMember[], source: string, bot: string): number {
    const insert = this.db.prepare(
      `INSERT INTO subscribers (external_id, username, first_name, last_name, source, bot, created_at, last_seen_at, ref_code)
       VALUES (?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')), ?, lower(hex(randomblob(4))))
       ON CONFLICT (channel, external_id) DO NOTHING`,
    );
    let added = 0;
    this.db.exec('BEGIN');
    try {
      for (const r of rows) {
        added += Number(insert.run(r.externalId, r.username, r.firstName, r.lastName, source, bot, r.joinedAt, r.lastSeenAt).changes);
      }
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    return added;
  }

  upsertSubscriber(externalId: string, username: string | null): Subscriber {
    this.db
      .prepare(
        `INSERT INTO subscribers (external_id, username, ref_code) VALUES (?, ?, lower(hex(randomblob(4))))
         ON CONFLICT (channel, external_id) DO UPDATE SET username = excluded.username`,
      )
      .run(externalId, username);
    const sub = this.getSubscriber(externalId)!;
    if (!sub.ref_code) {
      this.db.prepare(`UPDATE subscribers SET ref_code = lower(hex(randomblob(4))) WHERE id = ?`).run(sub.id);
      return this.getSubscriber(externalId)!;
    }
    return sub;
  }

  getSubscriber(externalId: string): Subscriber | undefined {
    return this.db
      .prepare(`SELECT * FROM subscribers WHERE channel = ? AND external_id = ?`)
      .get(DEST, externalId) as Subscriber | undefined;
  }

  setLanguage(id: number, language: string): void {
    // A member blocked by an owner keeps that status whatever they tap.
    this.db.prepare(`UPDATE subscribers SET language = ?, status = CASE WHEN banned = 1 THEN status ELSE 'active' END, state = CASE WHEN banned = 1 THEN state ELSE 'free' END WHERE id = ?`).run(language, id);
  }

  /**
   * After an offer the chat is left to the sale: no free pick reaches that member for this long
   * (nor while the warm-up before the offer is running). Results and paid picks are not held.
   */
  offerQuietMs = 60 * 60_000;

  /** An offer was just sent to this member (starts the quiet time for free picks). */
  markOffered(id: number, now = new Date()): void {
    this.db.prepare(`UPDATE subscribers SET offered_at = ? WHERE id = ?`).run(now.toISOString(), id);
  }

  /** In a sale right now: the warm-up is running, or an offer was sent less than `offerQuietMs` ago. */
  inSaleQuiet(sub: { state: string; offered_at?: string | null }, now = new Date()): boolean {
    return sub.state === 'warming' || (!!sub.offered_at && Date.parse(sub.offered_at) > now.getTime() - this.offerQuietMs);
  }

  setState(id: number, state: string): void {
    this.db.prepare(`UPDATE subscribers SET state = ? WHERE id = ?`).run(state, id);
  }

  getSubscriberById(id: number): Subscriber | undefined {
    return this.db.prepare(`SELECT * FROM subscribers WHERE id = ?`).get(id) as Subscriber | undefined;
  }

  subscribersInState(state: string): Subscriber[] {
    return this.db
      .prepare(`SELECT * FROM subscribers WHERE channel = ? AND status = 'active' AND state = ? AND language IS NOT NULL`)
      .all(DEST, state) as unknown as Subscriber[];
  }

  setBlocked(id: number): void {
    this.db
      .prepare(`UPDATE subscribers SET status = 'blocked', state = 'blocked', blocked_at = COALESCE(blocked_at, datetime('now')) WHERE id = ?`)
      .run(id);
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

  /** Records a batch we publish picks from without having seen it as the latest one. */
  ensureBatch(batchId: string, source: string): void {
    this.db
      .prepare(`INSERT INTO batches (id, source, generated_at, published_at) VALUES (?, ?, ?, datetime('now')) ON CONFLICT (id) DO NOTHING`)
      .run(batchId, source, new Date().toISOString());
  }

  /** Regular picks of a batch that went to everybody (broadcast or sent directly), not Premium extras. */
  freePicksInBatch(batchId: string): number {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS n FROM publications WHERE batch_id = ? AND destination = ? AND product = 'free' AND audience IN ('all', 'direct')`)
      .get(batchId, DEST) as { n: number };
    return row.n;
  }

  insertPublication(pick: Pick, batchId: string, product = 'free', audience: Publication['audience'] = 'direct'): number {
    const res = this.db
      .prepare(`INSERT INTO publications (pick_id, batch_id, destination, snapshot, product, audience) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(pick.id, batchId, DEST, JSON.stringify(pick), product, audience);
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

  /** Resolved free publications (the public record), newest first. */
  resolved(limit: number): Publication[] {
    return this.db
      .prepare(
        `SELECT * FROM publications WHERE destination = ? AND status != 'open' AND product = 'free'
         ORDER BY resolved_at DESC, id DESC LIMIT ?`,
      )
      .all(DEST, limit) as unknown as Publication[];
  }

  /** Every resolved pick or combo this subscriber actually received (free and paid), newest first: their own record. */
  userResolved(subscriberId: number, limit: number): Publication[] {
    return this.db
      .prepare(
        `SELECT p.* FROM publications p
         WHERE p.status != 'open'
           AND EXISTS (SELECT 1 FROM deliveries d WHERE d.publication_id = p.id AND d.subscriber_id = ?
                       AND d.kind = 'pick' AND d.message_id IS NOT NULL)
         ORDER BY p.resolved_at DESC, p.id DESC LIMIT ?`,
      )
      .all(subscriberId, limit) as unknown as Publication[];
  }

  /** Picks a member received that were resolved since `since`, newest first. */
  userResolvedSince(subscriberId: number, since: Date): Publication[] {
    return this.db
      .prepare(
        `SELECT p.* FROM publications p
         WHERE p.status != 'open' AND p.resolved_at >= ?
           AND EXISTS (SELECT 1 FROM deliveries d WHERE d.publication_id = p.id AND d.subscriber_id = ?
                       AND d.kind = 'pick' AND d.message_id IS NOT NULL)
         ORDER BY p.resolved_at DESC, p.id DESC`,
      )
      .all(since.toISOString().slice(0, 19).replace('T', ' '), subscriberId) as unknown as Publication[];
  }

  /**
   * Active members with no action for `days` days (never seen counts from when they joined;
   * imported members from when they were activated) who have not had a win-back message yet.
   */
  silentSubscribers(days: number, now = new Date()): Subscriber[] {
    const cutoff = new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 19).replace('T', ' ');
    return this.db
      .prepare(
        `SELECT s.* FROM subscribers s
         WHERE s.channel = ? AND s.status = 'active' AND s.language IS NOT NULL
           AND MAX(COALESCE(s.last_seen_at, s.created_at), COALESCE(s.activated_at, '')) < ?
           AND NOT EXISTS (SELECT 1 FROM events e WHERE e.subscriber_id = s.id AND e.type = 'winback.sent')
           AND (SELECT COUNT(*) FROM events e WHERE e.subscriber_id = s.id AND e.type = 'winback.failed') < 3`,
      )
      .all(DEST, cutoff) as unknown as Subscriber[];
  }

  /** Resolved paid/recovery picks one subscriber received, newest first. */
  userPaidResults(subscriberId: number): Publication[] {
    return this.db
      .prepare(
        `SELECT DISTINCT p.* FROM publications p JOIN deliveries d ON d.publication_id = p.id
         WHERE d.subscriber_id = ? AND d.kind = 'pick' AND p.product != 'free' AND p.status != 'open'
         ORDER BY p.resolved_at DESC, p.id DESC`,
      )
      .all(subscriberId) as unknown as Publication[];
  }

  // Deliveries ----------------------------------------------------------------

  insertDelivery(d: Omit<Delivery, 'id'> & { error?: string | null }): void {
    this.db
      .prepare(`INSERT INTO deliveries (publication_id, subscriber_id, kind, message_id, error, stage) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(d.publication_id, d.subscriber_id, d.kind, d.message_id, d.error ?? null, d.stage ?? null);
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

  // Offers and purchases --------------------------------------------------------

  createOffer(o: Omit<Offer, 'id' | 'created_at'>): Offer {
    const res = this.db
      .prepare(`INSERT INTO offers (product_id, price, currency, cap, deadline, reason) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(o.product_id, o.price, o.currency, o.cap, o.deadline, o.reason);
    return this.getOffer(Number(res.lastInsertRowid))!;
  }

  getOffer(id: number): Offer | undefined {
    return this.db.prepare(`SELECT * FROM offers WHERE id = ?`).get(id) as Offer | undefined;
  }

  /** Newest offer for a product that is still open (before deadline, under cap). */
  /** `minLeftMs`: only an offer with at least this much time left (a member must not get one that is about to close). */
  activeOffer(productId: string, reason: Offer['reason'], now = new Date(), minLeftMs = 0): Offer | undefined {
    const offers = this.db
      .prepare(`SELECT * FROM offers WHERE product_id = ? AND reason = ? AND deadline > ? ORDER BY id DESC`)
      .all(productId, reason, new Date(now.getTime() + minLeftMs).toISOString()) as unknown as Offer[];
    return offers.find((o) => this.purchaseCount(o.id) < o.cap);
  }

  purchaseCount(offerId: number): number {
    const row = this.db.prepare(`SELECT COUNT(*) AS n FROM purchases WHERE offer_id = ? AND status = 'paid'`).get(offerId) as { n: number };
    return row.n;
  }

  hasPurchased(offerId: number, subscriberId: number): boolean {
    return !!this.db.prepare(`SELECT 1 FROM purchases WHERE offer_id = ? AND subscriber_id = ?`).get(offerId, subscriberId);
  }

  insertPurchase(p: { offerId: number; subscriberId: number; provider: string; paymentRef: string | null; amount: number; currency: string }): number {
    const res = this.db
      .prepare(`INSERT INTO purchases (offer_id, subscriber_id, provider, payment_ref, amount, currency) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(p.offerId, p.subscriberId, p.provider, p.paymentRef, p.amount, p.currency);
    return Number(res.lastInsertRowid);
  }

  // Durable jobs -----------------------------------------------------------------------

  addJob(kind: string, subscriberId: number, payload: object, dueAt: Date): number {
    const res = this.db
      .prepare(`INSERT INTO jobs (kind, subscriber_id, payload, due_at) VALUES (?, ?, ?, ?)`)
      .run(kind, subscriberId, JSON.stringify(payload), dueAt.toISOString());
    return Number(res.lastInsertRowid);
  }

  dueJobs(now = new Date()): Job[] {
    return this.db
      .prepare(`SELECT * FROM jobs WHERE status = 'pending' AND due_at <= ? ORDER BY due_at, id`)
      .all(now.toISOString()) as unknown as Job[];
  }

  setJobStatus(id: number, status: Job['status']): void {
    this.db.prepare(`UPDATE jobs SET status = ? WHERE id = ?`).run(status, id);
  }

  retryJob(id: number, dueAt: Date): void {
    this.db.prepare(`UPDATE jobs SET attempts = attempts + 1, due_at = ? WHERE id = ?`).run(dueAt.toISOString(), id);
  }

  /** Pending jobs of a subscriber whose kind starts with `prefix`. */
  pendingJobs(subscriberId: number, prefix: string): number {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS n FROM jobs WHERE subscriber_id = ? AND status = 'pending' AND kind LIKE ?`)
      .get(subscriberId, `${prefix}%`) as { n: number };
    return row.n;
  }

  cancelJobs(subscriberId: number, prefix: string): void {
    this.db
      .prepare(`UPDATE jobs SET status = 'cancelled' WHERE subscriber_id = ? AND status = 'pending' AND kind LIKE ?`)
      .run(subscriberId, `${prefix}%`);
  }

  /** The user holds a recovery/gift pick that is still waiting for its result. */
  hasOpenFreebie(subscriberId: number): boolean {
    return !!this.db
      .prepare(
        `SELECT 1 FROM publications p JOIN deliveries d ON d.publication_id = p.id
         WHERE d.subscriber_id = ? AND d.kind = 'pick' AND d.message_id IS NOT NULL
           AND p.status = 'open' AND p.product IN ('recovery', 'gift')`,
      )
      .get(subscriberId);
  }

  // Media cache and meta -------------------------------------------------------------

  getMedia(key: string): string | undefined {
    return (this.db.prepare(`SELECT file_id FROM media_cache WHERE key = ?`).get(key) as { file_id: string } | undefined)?.file_id;
  }

  setMedia(key: string, fileId: string): void {
    this.db.prepare(`INSERT OR REPLACE INTO media_cache (key, file_id) VALUES (?, ?)`).run(key, fileId);
  }

  deleteMedia(key: string): void {
    this.db.prepare(`DELETE FROM media_cache WHERE key = ?`).run(key);
  }

  setMeta(key: string, value: string): void {
    this.db.prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)`).run(key, value);
  }

  /** A test save. Null when it worked; otherwise why the database cannot be written (disk full, read-only, damaged). */
  saveError(): string | null {
    try {
      this.setMeta('write_probe', new Date().toISOString());
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  }

  /** Admin switch stored in meta ('1' = on). */
  flag(key: 'sales_paused' | 'publishing_paused'): boolean {
    return this.getMeta(key) === '1';
  }

  /** Brings a blocked user back (admin action or the user unblocked the bot). */
  /** Owner block: stops everything and survives /start (see setUnblocked). */
  setBanned(id: number): void {
    this.setBlocked(id);
    this.db.prepare(`UPDATE subscribers SET banned = 1 WHERE id = ?`).run(id);
  }

  setUnblocked(id: number): void {
    this.db
      .prepare(`UPDATE subscribers SET banned = 0, status = 'active', state = CASE WHEN language IS NULL THEN 'new' ELSE 'free' END, blocked_at = NULL WHERE id = ?`)
      .run(id);
  }

  getMeta(key: string): string | undefined {
    return (this.db.prepare(`SELECT value FROM meta WHERE key = ?`).get(key) as { value: string } | undefined)?.value;
  }

  // Resumable sends ------------------------------------------------------------------

  /**
   * Broadcast picks still owed to a subscriber (no successful delivery, fewer than 3 failed
   * attempts, published in the last day and still open):
   *   - 'all' picks → every active subscriber who was subscribed when it was published
   *   - 'all' and 'premium' picks → Premium subscribers, up to `premiumDailyCap` picks a day
   */
  owedPicks(
    premiumDailyCap = 10,
    now = new Date(),
    free?: { maxOpen: number; waitForResults: boolean; perDay?: number },
    /** Members without Premium get this many picks of each batch, chosen at random per member (see memberOrder). */
    randomPerBatch?: number,
    /**
     * By group instead of at random: everyone in a group gets the same picks of the batch, and a group
     * whose turn comes later gets picks that start later. `perSecond` is the sending speed (to work out
     * when each group's turn ends) and `leadMs` the time a member should have left to bet.
     */
    byGroup?: { perSecond: number; leadMs: number },
  ): Array<{ publication: Publication; subscriberId: number; seen: string; grp: number | null }> {
    // This runs every minute with tens of thousands of members, so it must stay small: a row per
    // member and pick, held in memory all at once, took more memory than the server has.
    // 1) Only picks that can still be bet on (a pick stays 'open' until its result arrives, long after kickoff).
    const pubs = new Map<number, { pub: Publication; deadline: number }>();
    const pubOf = (pid: number) => {
      let hit = pubs.get(pid);
      if (!hit) {
        const pub = this.getPublication(pid)!;
        const p = JSON.parse(pub.snapshot) as Pick;
        hit = { pub, deadline: Date.parse(p.expiresAt ?? p.kickoffAt) };
        pubs.set(pid, hit);
      }
      return hit;
    };
    const live = (
      this.db
        .prepare(`SELECT id FROM publications WHERE audience IN ('all', 'premium') AND status = 'open' AND published_at > datetime('now', '-1 day') ORDER BY id`)
        .all() as Array<{ id: number }>
    )
      .map((r) => Number(r.id))
      .filter((id) => pubOf(id).deadline > now.getTime());
    if (live.length === 0) return [];
    // 2) Only members who can get a free pick now: between batches nearly everybody already has all the
    // open picks they may hold, and they are left out before any row is made. Premium has no such limit.
    const maxOpen = free ? (free.waitForResults ? 1 : free.maxOpen) : null;
    const iso = now.toISOString();
    const query = this.db.prepare(
      `WITH m AS MATERIALIZED (
         SELECT s.id AS id, s.channel AS channel, s.created_at AS created_at,
                EXISTS (SELECT 1 FROM subscriptions u WHERE u.subscriber_id = s.id AND u.ends_at > ?) AS premium
         FROM subscribers s
         WHERE s.status = 'active' AND s.language IS NOT NULL
           AND s.state != 'warming' AND (s.offered_at IS NULL OR s.offered_at <= ?)
           AND (? IS NULL
                OR EXISTS (SELECT 1 FROM subscriptions u WHERE u.subscriber_id = s.id AND u.ends_at > ?)
                OR ((? IS NULL OR s.free_day IS NOT ? OR s.free_today < ?)
                    AND (SELECT COUNT(*) FROM publications po
                         WHERE po.status = 'open' AND po.product = 'free'
                           AND EXISTS (SELECT 1 FROM deliveries dd WHERE dd.publication_id = po.id AND dd.subscriber_id = s.id
                                       AND dd.kind = 'pick' AND dd.message_id IS NOT NULL)) < ?))
       )
       SELECT p.id AS pid, m.id AS sid, (p.audience = 'all' AND m.created_at <= p.published_at) AS basic
       FROM publications p JOIN m ON m.channel = p.destination
       WHERE p.id IN (${live.join(',')})
         AND ((p.audience = 'all' AND m.created_at <= p.published_at) OR m.premium)
         AND NOT EXISTS (SELECT 1 FROM deliveries d WHERE d.publication_id = p.id AND d.subscriber_id = m.id
                         AND d.kind = 'pick' AND d.message_id IS NOT NULL)
         AND (SELECT COUNT(*) FROM deliveries d WHERE d.publication_id = p.id AND d.subscriber_id = m.id
              AND d.kind = 'pick' AND d.message_id IS NULL) < 3
       ORDER BY p.id, m.id`,
    );
    // 3) Three numbers per row, read one at a time; what is known per member (group, last seen) is
    // looked up once per member, not copied into every row.
    const pids: number[] = [];
    const sids: number[] = [];
    const basics: number[] = [];
    // The daily limit is checked first: it is two columns of the member's own row, so everybody
    // who already has today's free picks is left out without looking at a single delivery.
    const perDay = free?.perDay || null;
    const today = iso.slice(0, 10);
    for (const r of query.iterate(iso, new Date(now.getTime() - this.offerQuietMs).toISOString(), maxOpen, iso, perDay, today, perDay, maxOpen) as Iterable<{ pid: number; sid: number; basic: number }>) {
      pids.push(Number(r.pid));
      sids.push(Number(r.sid));
      basics.push(Number(r.basic));
    }
    const memberStmt = this.db.prepare(`SELECT grp, COALESCE(last_seen_at, created_at) AS seen, free_day, free_today FROM subscribers WHERE id = ?`);
    const memberOf = (sid: number) => memberStmt.get(sid) as { grp: number | null; seen: string; free_day: string | null; free_today: number };
    // Every pick of a batch is equally good, so each member without Premium gets `randomPerBatch`
    // of them, not all: by group (the same picks for a whole group, different between groups) or,
    // without groups, a different pair for each member. Either way the batch is spread, so some
    // members always have a winning day. Picks that can no longer be bet on are not chosen.
    const premium = new Map<number, boolean>();
    const isPremium = (sid: number) => premium.get(sid) ?? (premium.set(sid, !!this.activeSubscription(sid, now)), premium.get(sid)!);
    const chosen = new Map<number, number[]>(); // member → the picks chosen for them
    const choose = (sid: number, pid: number) => {
      const list = chosen.get(sid);
      if (list) list.push(pid);
      else chosen.set(sid, [pid]);
    };
    if (randomPerBatch !== undefined) {
      // One entry per member and batch, with the picks of that batch still owed to them.
      const perBatch = new Map<string, Map<number, MemberBatch>>();
      const entries: MemberBatch[] = [];
      for (let i = 0; i < pids.length; i++) {
        const sid = sids[i]!;
        if (!basics[i] || isPremium(sid)) continue;
        const { pub } = pubOf(pids[i]!);
        let members = perBatch.get(pub.batch_id);
        if (!members) perBatch.set(pub.batch_id, (members = new Map()));
        let entry = members.get(sid);
        if (!entry) {
          entry = { sid, grp: memberOf(sid).grp, batch: pub.batch_id, pids: [] };
          members.set(sid, entry);
          entries.push(entry);
        }
        entry.pids.push(pids[i]!);
      }
      if (byGroup) this.chooseByGroup(entries, pubOf, choose, randomPerBatch, byGroup, now);
      else {
        for (const entry of entries) {
          const left = randomPerBatch - this.freePicksReceivedInBatch(entry.sid, entry.batch);
          if (left <= 0) continue;
          entry.pids
            .sort((a, b) => memberOrder(entry.sid, pubOf(a).pub.pick_id) - memberOrder(entry.sid, pubOf(b).pub.pick_id))
            .slice(0, left)
            .forEach((pid) => choose(entry.sid, pid));
        }
      }
    }
    // Premium extras count against the subscriber's daily cap.
    const sentToday = new Map<number, number>();
    const out: Array<{ publication: Publication; subscriberId: number; seen: string; grp: number | null }> = [];
    // Free members: too much free content hurts sales, so free picks are rationed (see `free`).
    const room = new Map<number, number>(); // free picks this subscriber may still get in this round
    for (let i = 0; i < pids.length; i++) {
      const pid = pids[i]!;
      const sid = sids[i]!;
      const basic = !!basics[i];
      if (randomPerBatch !== undefined && basic && !isPremium(sid) && !chosen.get(sid)?.includes(pid)) continue;
      // With the random share every pick is for everybody, so Premium's daily cap counts them all.
      if (!basic || (randomPerBatch !== undefined && isPremium(sid))) {
        const n = sentToday.get(sid) ?? this.picksToday(sid);
        if (n >= premiumDailyCap) continue;
        sentToday.set(sid, n + 1);
      } else if (free && !isPremium(sid)) {
        let left = room.get(sid);
        if (left === undefined) {
          const open = this.openPicksOf(sid);
          const blocked = open.paid > 0 || this.pendingJobs(sid, 'deliver') > 0 || (free.waitForResults && open.free > 0);
          left = blocked ? 0 : Math.max(0, free.maxOpen - open.free);
          if (perDay !== null) {
            const m = memberOf(sid);
            left = Math.min(left, Math.max(0, perDay - (m.free_day === today ? m.free_today : 0)));
          }
        }
        if (left <= 0) {
          room.set(sid, 0);
          continue;
        }
        room.set(sid, left - 1);
      }
      const member = memberOf(sid);
      out.push({ publication: pubOf(pid).pub, subscriberId: sid, seen: member.seen, grp: member.grp });
    }
    return out;
  }

  /**
   * Which picks of a batch each member gets when picks go by group (see owedPicks).
   *   1. Count the messages each group still needs: groups are sent in order, so that gives the
   *      moment each group's turn ends.
   *   2. A group's order of the batch's picks: by kickoff, starting one pick further for each
   *      group (so groups differ), with the picks that leave time to bet after its turn first.
   *   3. The first `perBatch` of that order are the group's picks: stored once (group_picks), so a
   *      later run gives the rest of the group the same ones, and they are the group's record.
   *   4. Each member takes from their group's order, skipping what they already have; a pick that
   *      started before their turn is replaced by the next one in the order.
   */
  private chooseByGroup(
    entries: MemberBatch[],
    pubOf: (pid: number) => { pub: Publication; deadline: number },
    choose: (sid: number, pid: number) => void,
    perBatch: number,
    speed: { perSecond: number; leadMs: number },
    now: Date,
  ): void {
    // Members who joined after the last regroup have no group yet: a group of their own, sent last.
    const last = (this.db.prepare(`SELECT COALESCE(MAX(grp), 0) AS g FROM subscribers`).get() as { g: number }).g + 1;
    const leftOf = new Map<MemberBatch, number>();
    const messages = new Map<number, number>();
    const batchPubs = new Map<string, Set<number>>();
    for (const entry of entries) {
      let open = batchPubs.get(entry.batch);
      if (!open) batchPubs.set(entry.batch, (open = new Set()));
      for (const pid of entry.pids) open.add(pid);
      const left = perBatch - this.freePicksReceivedInBatch(entry.sid, entry.batch);
      if (left <= 0) continue;
      leftOf.set(entry, left);
      const g = entry.grp ?? last;
      messages.set(g, (messages.get(g) ?? 0) + Math.min(left, entry.pids.length));
    }
    let ahead = 0;
    const turnEnds = new Map<number, number>();
    for (const g of [...messages.keys()].sort((a, b) => a - b)) {
      ahead += messages.get(g)!;
      turnEnds.set(g, now.getTime() + (ahead / speed.perSecond) * 1000);
    }
    const orders = new Map<string, number[]>();
    const orderOf = (batch: string, g: number): number[] => {
      const key = `${batch}|${g}`;
      let order = orders.get(key);
      if (order) return order;
      const open = [...batchPubs.get(batch)!].sort((a, b) => pubOf(a).deadline - pubOf(b).deadline || a - b);
      const turn = (g - 1) % open.length;
      const rotated = [...open.slice(turn), ...open.slice(0, turn)];
      const end = turnEnds.get(g) ?? now.getTime();
      const byTime = [
        ...rotated.filter((pid) => pubOf(pid).deadline >= end + speed.leadMs), // time to bet after the group's turn
        ...rotated.filter((pid) => pubOf(pid).deadline > end && pubOf(pid).deadline < end + speed.leadMs), // little time
        ...rotated.filter((pid) => pubOf(pid).deadline <= end), // may start during the turn: last resort
      ];
      const given = this.groupPicks(batch, g);
      for (const pid of byTime) {
        if (given.length >= perBatch) break;
        if (given.includes(pid)) continue;
        this.addGroupPick(batch, g, pid, given.length);
        given.push(pid);
      }
      order = [...given, ...byTime.filter((pid) => !given.includes(pid))];
      orders.set(key, order);
      return order;
    };
    for (const entry of entries) {
      const left = leftOf.get(entry);
      if (!left) continue;
      let n = 0;
      for (const pid of orderOf(entry.batch, entry.grp ?? last)) {
        if (n >= left) break;
        if (!entry.pids.includes(pid)) continue;
        choose(entry.sid, pid);
        n++;
      }
    }
  }

  /** True when this pick or result already reached the member (a successful delivery of that kind). */
  hasDelivery(publicationId: number, subscriberId: number, kind: 'pick' | 'result'): boolean {
    return !!this.db
      .prepare(`SELECT 1 FROM deliveries WHERE publication_id = ? AND subscriber_id = ? AND kind = ? AND message_id IS NOT NULL LIMIT 1`)
      .get(publicationId, subscriberId, kind);
  }

  /** Members with a command menu of their own: those who chose their language themselves. */
  membersWithOwnMenu(): Subscriber[] {
    return this.db
      .prepare(
        `SELECT s.* FROM subscribers s
          WHERE s.channel = ? AND s.status = 'active' AND s.language IS NOT NULL
            AND EXISTS (SELECT 1 FROM events e WHERE e.subscriber_id = s.id AND e.type = 'user.language')`,
      )
      .all(DEST) as unknown as Subscriber[];
  }

  /** Free picks of one batch that already reached this subscriber. */
  freePicksReceivedInBatch(subscriberId: number, batchId: string): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(DISTINCT p.id) AS n FROM deliveries d JOIN publications p ON p.id = d.publication_id
         WHERE d.subscriber_id = ? AND p.batch_id = ? AND p.product = 'free' AND d.kind = 'pick' AND d.message_id IS NOT NULL`,
      )
      .get(subscriberId, batchId) as { n: number };
    return row.n;
  }

  /** Picks this subscriber received that have no result yet: free ones, and paid or gifted products. */
  openPicksOf(subscriberId: number): { free: number; paid: number } {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(p.product = 'free'), 0) AS free, COALESCE(SUM(p.product != 'free'), 0) AS paid
         FROM publications p
         WHERE p.status = 'open'
           AND EXISTS (SELECT 1 FROM deliveries d WHERE d.publication_id = p.id AND d.subscriber_id = ?
                       AND d.kind = 'pick' AND d.message_id IS NOT NULL)`,
      )
      .get(subscriberId) as { free: number; paid: number };
    return { free: Number(row.free), paid: Number(row.paid) };
  }

  /** Free picks sent to a member today (UTC), from the count kept on their own row (see countFreePick). */
  freePicksToday(subscriberId: number, now = new Date()): number {
    const r = this.db.prepare(`SELECT free_day, free_today FROM subscribers WHERE id = ?`).get(subscriberId) as { free_day: string | null; free_today: number } | undefined;
    return r && r.free_day === now.toISOString().slice(0, 10) ? r.free_today : 0;
  }

  /** One more free pick sent to this member today: the count the daily limit reads. */
  countFreePick(subscriberId: number, now = new Date()): void {
    const today = now.toISOString().slice(0, 10);
    this.db.prepare(`UPDATE subscribers SET free_today = CASE WHEN free_day = ? THEN free_today + 1 ELSE 1 END, free_day = ? WHERE id = ?`).run(today, today, subscriberId);
  }

  /** Regular picks (not paid products) delivered to a subscriber today (UTC). */
  picksToday(subscriberId: number): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM deliveries d JOIN publications p ON p.id = d.publication_id
         WHERE d.subscriber_id = ? AND d.kind = 'pick' AND d.message_id IS NOT NULL AND p.product = 'free'
           AND d.sent_at >= date('now')`,
      )
      .get(subscriberId) as { n: number };
    return row.n;
  }

  // Subscriptions ---------------------------------------------------------------------

  /** The subscription that is active now, if any (the one ending last). */
  activeSubscription(subscriberId: number, now = new Date()): Subscription | undefined {
    return this.db
      .prepare(`SELECT * FROM subscriptions WHERE subscriber_id = ? AND ends_at > ? ORDER BY ends_at DESC LIMIT 1`)
      .get(subscriberId, now.toISOString()) as Subscription | undefined;
  }

  /** Starts a plan, or extends the current one: the new period begins when the active one ends. */
  addSubscription(s: { subscriberId: number; planId: string; days: number; amount: number; currency: string; provider: string }, now = new Date()): Subscription {
    const current = this.activeSubscription(s.subscriberId, now);
    const start = current ? new Date(current.ends_at) : now;
    const end = new Date(start.getTime() + s.days * 86_400_000);
    this.db
      .prepare(`INSERT INTO subscriptions (subscriber_id, plan_id, starts_at, ends_at, amount, currency, provider) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(s.subscriberId, s.planId, start.toISOString(), end.toISOString(), s.amount, s.currency, s.provider);
    return this.activeSubscription(s.subscriberId, now)!;
  }

  /** Adds one paid period ending at `endsAt` (recurring renewals: the provider gives the period end). */
  addSubscriptionPeriod(s: { subscriberId: number; planId: string; endsAt: Date; amount: number; currency: string; provider: string; recurringId: number }, now = new Date()): Subscription {
    const current = this.activeSubscription(s.subscriberId, now);
    const start = current ? new Date(current.ends_at) : now;
    this.db
      .prepare(`INSERT INTO subscriptions (subscriber_id, plan_id, starts_at, ends_at, amount, currency, provider, recurring_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(s.subscriberId, s.planId, start.toISOString(), s.endsAt.toISOString(), s.amount, s.currency, s.provider, s.recurringId);
    return this.activeSubscription(s.subscriberId, now)!;
  }

  /** Ends Premium access now (revoke, suspension, dispute, refund). Returns how many periods were cut. */
  endAccess(subscriberId: number, now = new Date()): number {
    const iso = now.toISOString();
    this.db.prepare(`UPDATE subscriptions SET starts_at = ? WHERE subscriber_id = ? AND starts_at > ?`).run(iso, subscriberId, iso);
    return Number(this.db.prepare(`UPDATE subscriptions SET ends_at = ? WHERE subscriber_id = ? AND ends_at > ?`).run(iso, subscriberId, iso).changes);
  }

  // Recurring agreements -----------------------------------------------------------------

  createRecurring(r: { subscriberId: number; planId: string; offerId: number; provider: string; sessionId: string; checkoutUrl?: string | null }): Recurring {
    this.db
      .prepare(`INSERT OR IGNORE INTO recurring (subscriber_id, plan_id, offer_id, provider, session_id, checkout_url) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(r.subscriberId, r.planId, r.offerId, r.provider, r.sessionId, r.checkoutUrl ?? null);
    return this.getRecurringBySession(r.sessionId)!;
  }

  getRecurringBySession(sessionId: string): Recurring | undefined {
    return this.db.prepare(`SELECT * FROM recurring WHERE session_id = ?`).get(sessionId) as Recurring | undefined;
  }

  getRecurring(id: number): Recurring | undefined {
    return this.db.prepare(`SELECT * FROM recurring WHERE id = ?`).get(id) as Recurring | undefined;
  }

  /** The member's agreement that is paid and still charging (active or past due), if any. */
  renewingRecurring(subscriberId: number): Recurring | undefined {
    return this.db
      .prepare(`SELECT * FROM recurring WHERE subscriber_id = ? AND status IN ('active', 'past_due') AND renews = 1 ORDER BY id DESC LIMIT 1`)
      .get(subscriberId) as Recurring | undefined;
  }

  /** The member's most recent agreement that was ever paid (unpaid checkouts are left out). */
  latestRecurring(subscriberId: number): Recurring | undefined {
    return this.db
      .prepare(`SELECT * FROM recurring WHERE subscriber_id = ? AND status != 'pending' ORDER BY id DESC LIMIT 1`)
      .get(subscriberId) as Recurring | undefined;
  }

  /** A checkout started but not paid yet, for this plan (reused instead of creating another). */
  pendingRecurring(subscriberId: number, planId: string): Recurring | undefined {
    return this.db
      .prepare(`SELECT * FROM recurring WHERE subscriber_id = ? AND plan_id = ? AND status = 'pending' AND created_at > datetime('now', '-23 hours') ORDER BY id DESC LIMIT 1`)
      .get(subscriberId, planId) as Recurring | undefined;
  }

  updateRecurring(
    id: number,
    f: { status?: Recurring['status']; renews?: number; current_period_end?: string | null; failed_payments?: number; cancel_reason?: string | null; canceled_at?: string | null },
  ): void {
    const keys = Object.keys(f) as Array<keyof typeof f & string>;
    if (!keys.length) return;
    this.db
      .prepare(`UPDATE recurring SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`)
      .run(...keys.map((k) => f[k] as string | number | null), id);
  }

  /** Agreements to check with the provider: unpaid checkouts of the last day, and paid ones near or past their period end. */
  recurringToCheck(now = new Date(), withinMs = 2 * 3600_000): Recurring[] {
    return this.db
      .prepare(
        `SELECT * FROM recurring WHERE (status = 'pending' AND created_at > datetime('now', '-1 day'))
           OR (status = 'canceled' AND cancel_reason = 'owner' AND current_period_end IS NULL AND created_at > datetime('now', '-1 day'))
           OR (status IN ('active', 'past_due') AND (current_period_end IS NULL OR current_period_end < ?))`,
      )
      .all(new Date(now.getTime() + withinMs).toISOString()) as unknown as Recurring[];
  }

  /** Payments recorded for an agreement (its plan offer and member). */
  recurringPayments(r: Recurring): Array<{ id: number; payment_ref: string | null; amount: number }> {
    return this.db
      .prepare(`SELECT id, payment_ref, amount FROM purchases WHERE offer_id = ? AND subscriber_id = ? ORDER BY id`)
      .all(r.offer_id, r.subscriber_id) as Array<{ id: number; payment_ref: string | null; amount: number }>;
  }

  hasPaymentRef(ref: string): boolean {
    return !!this.db.prepare(`SELECT 1 FROM purchases WHERE payment_ref = ?`).get(ref);
  }

  setPurchaseRef(purchaseId: number, ref: string): void {
    this.db.prepare(`UPDATE purchases SET payment_ref = ? WHERE id = ?`).run(ref, purchaseId);
  }

  /** Marks the member's payments of an agreement as refunded or disputed (they stop counting as revenue). */
  setPurchasesStatus(r: Recurring, status: 'refunded' | 'disputed', paymentRef?: string): void {
    if (paymentRef) this.db.prepare(`UPDATE purchases SET status = ? WHERE payment_ref = ?`).run(status, paymentRef);
    else this.db.prepare(`UPDATE purchases SET status = ? WHERE offer_id = ? AND subscriber_id = ? AND status = 'paid' AND id = (SELECT MAX(id) FROM purchases WHERE offer_id = ? AND subscriber_id = ?)`).run(status, r.offer_id, r.subscriber_id, r.offer_id, r.subscriber_id);
  }

  userSubscriptions(subscriberId: number): Subscription[] {
    return this.db.prepare(`SELECT * FROM subscriptions WHERE subscriber_id = ? ORDER BY id`).all(subscriberId) as unknown as Subscription[];
  }

  /** A pick of this product was delivered to the user today (UTC). */
  deliveredToday(subscriberId: number, product: string): boolean {
    return !!this.db
      .prepare(
        `SELECT 1 FROM deliveries d JOIN publications p ON p.id = d.publication_id
         WHERE d.subscriber_id = ? AND d.kind = 'pick' AND d.message_id IS NOT NULL AND p.product = ? AND d.sent_at >= date('now')`,
      )
      .get(subscriberId, product);
  }

  /**
   * Result replies still owed: resolved publications × subscribers who got the pick but
   * no result yet (fewer than 3 failed attempts). Only results after 'reconcile_since'.
   */
  owedResults(publicationId?: number): Array<{ publication: Publication; subscriberId: number; messageId: number }> {
    const since = this.getMeta('reconcile_since') ?? '9999';
    const rows = this.db
      .prepare(
        `SELECT p.id AS pid, s.id AS sid, MAX(d.message_id) AS mid FROM publications p
           JOIN deliveries d ON d.publication_id = p.id AND d.kind = 'pick' AND d.message_id IS NOT NULL
           JOIN subscribers s ON s.id = d.subscriber_id AND s.status = 'active'
         WHERE p.status != 'open' AND (p.id = ? OR (? IS NULL AND p.resolved_at >= ? AND p.resolved_at > datetime('now', '-1 day')))
           AND NOT EXISTS (SELECT 1 FROM deliveries r WHERE r.publication_id = p.id AND r.subscriber_id = s.id
                           AND r.kind = 'result' AND r.message_id IS NOT NULL)
           AND (SELECT COUNT(*) FROM deliveries r WHERE r.publication_id = p.id AND r.subscriber_id = s.id
                AND r.kind = 'result' AND r.message_id IS NULL) < 3
         GROUP BY p.id, s.id ORDER BY p.id, s.id`,
      )
      .all(publicationId ?? null, publicationId ?? null, since) as Array<{ pid: number; sid: number; mid: number }>;
    // One copy of each publication (and its snapshot), however many members it went to.
    const pubs = new Map<number, Publication>();
    const pubOf = (pid: number) => pubs.get(pid) ?? (pubs.set(pid, this.getPublication(pid)!), pubs.get(pid)!);
    // Members go out as ids: a full record per reply took about 2 KB each (the sender reads each member fresh on their turn).
    return rows.map((r) => ({ publication: pubOf(r.pid), subscriberId: Number(r.sid), messageId: r.mid }));
  }

  /** Lost results of the last day not yet told to the user (they may be waiting for a win or a pick to follow). */
  owedLosses(subscriberId?: number): Array<{ publication: Publication; subscriberId: number; messageId: number }> {
    // For one member (asked before every pick that goes out) the search starts from that member's own
    // deliveries: starting from the lost picks, it read every delivery of each of them for each message sent.
    const rows = (
      subscriberId === undefined
        ? this.db
            .prepare(
              `SELECT p.id AS pid, s.id AS sid, MAX(d.message_id) AS mid FROM publications p
                 JOIN deliveries d ON d.publication_id = p.id AND d.kind = 'pick' AND d.message_id IS NOT NULL
                 JOIN subscribers s ON s.id = d.subscriber_id AND s.status = 'active'
               WHERE p.status = 'lost' AND p.resolved_at > datetime('now', '-1 day')
                 AND NOT EXISTS (SELECT 1 FROM deliveries r WHERE r.publication_id = p.id AND r.subscriber_id = s.id AND r.kind = 'result')
               GROUP BY p.id, s.id ORDER BY p.id, s.id`,
            )
            .all()
        : this.db
            .prepare(
              `SELECT p.id AS pid, d.subscriber_id AS sid, MAX(d.message_id) AS mid
                 FROM deliveries d INDEXED BY deliveries_sub
                 CROSS JOIN publications p ON p.id = d.publication_id
                 CROSS JOIN subscribers s ON s.id = d.subscriber_id AND s.status = 'active'
               WHERE d.subscriber_id = ? AND d.kind = 'pick' AND d.message_id IS NOT NULL
                 AND p.status = 'lost' AND p.resolved_at > datetime('now', '-1 day')
                 AND NOT EXISTS (SELECT 1 FROM deliveries r WHERE r.publication_id = p.id AND r.subscriber_id = d.subscriber_id AND r.kind = 'result')
               GROUP BY p.id ORDER BY p.id`,
            )
            .all(subscriberId)
    ) as Array<{ pid: number; sid: number; mid: number }>;
    // One copy of each publication (and its snapshot), however many members it went to.
    const pubs = new Map<number, Publication>();
    const pubOf = (pid: number) => pubs.get(pid) ?? (pubs.set(pid, this.getPublication(pid)!), pubs.get(pid)!);
    // Members go out as ids: a full record per reply took about 2 KB each (the sender reads each member fresh on their turn).
    return rows.map((r) => ({ publication: pubOf(r.pid), subscriberId: Number(r.sid), messageId: r.mid }));
  }

  // Sale follow-ups ---------------------------------------------------------------

  scheduleFollowup(subscriberId: number, offerId: number, step: number, kind: Followup['kind'], dueAt: Date): void {
    this.db
      .prepare(`INSERT OR IGNORE INTO followups (subscriber_id, offer_id, step, kind, due_at) VALUES (?, ?, ?, ?, ?)`)
      .run(subscriberId, offerId, step, kind, dueAt.toISOString());
  }

  // Sales agent decisions and outcomes (what it learns from) ------------------------

  getDecision(subscriberId: number, offerId: number, policy: string): { arm: string; outcome: string } | undefined {
    return this.db
      .prepare(`SELECT arm, outcome FROM sale_decisions WHERE subscriber_id = ? AND offer_id = ? AND policy = ?`)
      .get(subscriberId, offerId, policy) as { arm: string; outcome: string } | undefined;
  }

  insertDecision(subscriberId: number, offerId: number, policy: string, arm: string): void {
    this.db
      .prepare(`INSERT OR IGNORE INTO sale_decisions (subscriber_id, offer_id, policy, arm) VALUES (?, ?, ?, ?)`)
      .run(subscriberId, offerId, policy, arm);
  }

  /** Records the outcome once: a pending decision becomes bought, no or expired. */
  setDecisionOutcome(subscriberId: number, offerId: number, outcome: 'bought' | 'no' | 'expired'): void {
    this.db
      .prepare(
        `UPDATE sale_decisions SET outcome = ?, outcome_at = datetime('now')
         WHERE subscriber_id = ? AND offer_id = ? AND outcome = 'pending'`,
      )
      .run(outcome, subscriberId, offerId);
  }

  /** Pending decisions whose offer has closed become 'expired' (no purchase). */
  expireDecisions(now = new Date()): number {
    const res = this.db
      .prepare(
        `UPDATE sale_decisions SET outcome = 'expired', outcome_at = datetime('now')
         WHERE outcome = 'pending' AND offer_id IN (SELECT id FROM offers WHERE deadline <= ?)`,
      )
      .run(now.toISOString());
    return Number(res.changes);
  }

  reservePick(subscriberId: number, offerId: number, pick: Pick): void {
    this.db
      .prepare(`INSERT OR IGNORE INTO reserved_picks (subscriber_id, offer_id, pick_id, snapshot) VALUES (?, ?, ?, ?)`)
      .run(subscriberId, offerId, pick.id, JSON.stringify(pick));
  }

  getReservedPick(subscriberId: number, offerId: number): Pick | undefined {
    const row = this.db
      .prepare(`SELECT snapshot FROM reserved_picks WHERE subscriber_id = ? AND offer_id = ?`)
      .get(subscriberId, offerId) as { snapshot: string } | undefined;
    return row ? (JSON.parse(row.snapshot) as Pick) : undefined;
  }

  /** Paid purchases a subscriber has made (optionally of one product). */
  purchasesBy(subscriberId: number, productId?: string): number {
    const row = (
      productId
        ? this.db
            .prepare(
              `SELECT COUNT(*) AS n FROM purchases pu JOIN offers o ON o.id = pu.offer_id
               WHERE pu.subscriber_id = ? AND pu.status = 'paid' AND o.product_id = ?`,
            )
            .get(subscriberId, productId)
        : this.db.prepare(`SELECT COUNT(*) AS n FROM purchases WHERE subscriber_id = ? AND status = 'paid'`).get(subscriberId)
    ) as { n: number };
    return row.n;
  }

  /** True if someone really paid `amount` for this product in the last `days` days. */
  soldAtPrice(productId: string, amount: number, days = 30): boolean {
    return !!this.db
      .prepare(
        `SELECT 1 FROM purchases pu JOIN offers o ON o.id = pu.offer_id
         WHERE o.product_id = ? AND pu.status = 'paid' AND pu.provider != 'simulated'
           AND ABS(pu.amount - ?) < 0.005 AND pu.created_at > datetime('now', ?)`,
      )
      .get(productId, amount, `-${days} days`);
  }

  /** The user has an offer that is still open and not answered. */
  hasOpenOffer(subscriberId: number, now = new Date()): boolean {
    return !!this.db
      .prepare(
        `SELECT 1 FROM sale_decisions d JOIN offers o ON o.id = d.offer_id
         WHERE d.subscriber_id = ? AND d.outcome = 'pending' AND o.deadline > ?`,
      )
      .get(subscriberId, now.toISOString());
  }

  // Combos: legs and their results ---------------------------------------------------

  insertComboLegs(publicationId: number, legIds: string[]): void {
    const stmt = this.db.prepare(`INSERT OR IGNORE INTO combo_legs (publication_id, pick_id) VALUES (?, ?)`);
    for (const id of legIds) stmt.run(publicationId, id);
  }

  /** Records a leg result; returns the open combo publications that contain this pick. */
  setLegStatus(pickId: string, status: string): number[] {
    this.db.prepare(`UPDATE combo_legs SET status = ? WHERE pick_id = ? AND status = 'open'`).run(status, pickId);
    return (
      this.db
        .prepare(
          `SELECT DISTINCT c.publication_id AS id FROM combo_legs c JOIN publications p ON p.id = c.publication_id
           WHERE c.pick_id = ? AND p.status = 'open'`,
        )
        .all(pickId) as Array<{ id: number }>
    ).map((r) => r.id);
  }

  legStatuses(publicationId: number): Map<string, string> {
    const rows = this.db.prepare(`SELECT pick_id, status FROM combo_legs WHERE publication_id = ?`).all(publicationId) as Array<{ pick_id: string; status: string }>;
    return new Map(rows.map((r) => [r.pick_id, r.status]));
  }

  /** Open legs of open combos (to poll their results). */
  openLegs(): string[] {
    return (
      this.db
        .prepare(
          `SELECT DISTINCT c.pick_id AS id FROM combo_legs c JOIN publications p ON p.id = c.publication_id
           WHERE c.status = 'open' AND p.status = 'open'`,
        )
        .all() as Array<{ id: string }>
    ).map((r) => r.id);
  }

  // Guarantees ----------------------------------------------------------------------

  /** Offer the guarantee once per lost paid publication. */
  offerGuarantee(subscriberId: number, publicationId: number): boolean {
    const res = this.db
      .prepare(`INSERT OR IGNORE INTO guarantees (subscriber_id, publication_id) VALUES (?, ?)`)
      .run(subscriberId, publicationId);
    return res.changes > 0;
  }

  /** Claim it: true only the first time, while it is still offered. */
  claimGuarantee(subscriberId: number, publicationId: number, accept: boolean): boolean {
    const res = this.db
      .prepare(`UPDATE guarantees SET status = ? WHERE subscriber_id = ? AND publication_id = ? AND status = 'offered'`)
      .run(accept ? 'claimed' : 'declined', subscriberId, publicationId);
    return res.changes > 0;
  }

  /**
   * Every guarantee with what became of it, read from what is already stored (no extra
   * records): the lost paid pick, the member's answer, and for a claimed one either the free
   * STAKE 10 sent (its sent.pick event, product 'recovery': the pick may be one that also went
   * out free) or how long it has been waiting for a pick.
   * Numbers only: the member is their bot id, no name.
   */
  guaranteeDetail(now = new Date()): Array<Record<string, unknown>> {
    const pickOf = (snapshot: string | null) => {
      if (!snapshot) return null;
      const p = JSON.parse(snapshot) as Pick;
      return { match: `${p.homeTeam} - ${p.awayTeam}`, market: p.market, selection: p.selection, odds: p.odds, kickoffAt: p.kickoffAt };
    };
    const rows = this.db
      .prepare(
        `SELECT g.subscriber_id AS member, g.publication_id AS lostPublication, g.status, g.created_at AS offeredAt, lp.product AS lostProduct,
                (SELECT e.created_at FROM events e
                  WHERE e.subscriber_id = g.subscriber_id AND e.type = 'sent.pick' AND json_extract(e.data, '$.product') = 'recovery' AND e.created_at >= g.created_at
                  ORDER BY e.id LIMIT 1) AS sentAt,
                (SELECT json_extract(e.data, '$.publicationId') FROM events e
                  WHERE e.subscriber_id = g.subscriber_id AND e.type = 'sent.pick' AND json_extract(e.data, '$.product') = 'recovery' AND e.created_at >= g.created_at
                  ORDER BY e.id LIMIT 1) AS sentPublication
           FROM guarantees g LEFT JOIN publications lp ON lp.id = g.publication_id
          ORDER BY g.created_at`,
      )
      .all() as Array<{ member: number; lostPublication: number; status: string; offeredAt: string; lostProduct: string | null; sentAt: string | null; sentPublication: number | null }>;
    const waiting = new Map<number, number>();
    for (const j of this.db.prepare(`SELECT subscriber_id, payload, created_at FROM jobs WHERE kind = 'deliver' AND status = 'pending'`).all() as Array<{ subscriber_id: number; payload: string; created_at: string }>) {
      const p = JSON.parse(j.payload) as { productId?: string; since?: number };
      if (p.productId === 'recovery') waiting.set(j.subscriber_id, p.since ?? Date.parse(j.created_at.replace(' ', 'T') + 'Z'));
    }
    return rows.map((r) => {
      const sent = r.sentPublication ? (this.db.prepare(`SELECT snapshot, status FROM publications WHERE id = ?`).get(r.sentPublication) as { snapshot: string; status: string }) : null;
      const since = r.status === 'claimed' && !sent ? waiting.get(r.member) : undefined;
      const state = r.status !== 'claimed' ? r.status : sent ? 'sent' : since !== undefined ? 'waiting' : 'not sent';
      return {
        member: r.member,
        lostProduct: r.lostProduct,
        offeredAt: r.offeredAt,
        state,
        ...(since !== undefined ? { waitingSince: new Date(since).toISOString(), waitingMinutes: Math.floor((now.getTime() - since) / 60_000) } : {}),
        ...(sent ? { sentAt: r.sentAt, pick: pickOf(sent.snapshot), result: sent.status } : {}),
      };
    });
  }

  // Referrals -----------------------------------------------------------------------

  getSubscriberByRefCode(code: string): Subscriber | undefined {
    return this.db.prepare(`SELECT * FROM subscribers WHERE ref_code = ?`).get(code) as Subscriber | undefined;
  }

  /** Sets who invited this user, only if not set yet and not themselves. */
  setReferredBy(subscriberId: number, referrerId: number): boolean {
    if (subscriberId === referrerId) return false;
    const res = this.db
      .prepare(`UPDATE subscribers SET referred_by = ? WHERE id = ? AND referred_by IS NULL`)
      .run(referrerId, subscriberId);
    return res.changes > 0;
  }

  /** Friends who joined with this user's link and chose a language (real followers). */
  qualifiedReferrals(referrerId: number): number {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS n FROM subscribers WHERE referred_by = ? AND language IS NOT NULL`)
      .get(referrerId) as { n: number };
    return row.n;
  }

  /** Free gifts already earned by referrals. */
  referralGifts(referrerId: number): number {
    const row = this.db.prepare(`SELECT referral_gifts AS n FROM subscribers WHERE id = ?`).get(referrerId) as { n: number };
    return row?.n ?? 0;
  }

  addReferralGift(referrerId: number): void {
    this.db.prepare(`UPDATE subscribers SET referral_gifts = referral_gifts + 1 WHERE id = ?`).run(referrerId);
  }

  /** Per arm: shown, bought, failed (no + expired), pending. */
  /**
   * Telegram ids whose decisions the sales tests ignore when learning (the owners' own
   * accounts: they tap everything while testing and would teach the agent the wrong thing).
   */
  learningExcluded: string[] = [];

  armStats(policy: string): Array<{ arm: string; shown: number; bought: number; failed: number; pending: number }> {
    return this.db
      .prepare(
        `SELECT arm, COUNT(*) AS shown,
                SUM(outcome = 'bought') AS bought,
                SUM(outcome IN ('no', 'expired')) AS failed,
                SUM(outcome = 'pending') AS pending
         FROM sale_decisions WHERE policy = ?
           AND subscriber_id NOT IN (SELECT id FROM subscribers WHERE external_id IN (SELECT value FROM json_each(?)))
         GROUP BY arm`,
      )
      .all(policy, JSON.stringify(this.learningExcluded)) as unknown as Array<{ arm: string; shown: number; bought: number; failed: number; pending: number }>;
  }

  dueFollowups(now = new Date()): Followup[] {
    return this.db
      .prepare(`SELECT * FROM followups WHERE status = 'pending' AND due_at <= ? ORDER BY due_at, id`)
      .all(now.toISOString()) as unknown as Followup[];
  }

  setFollowupStatus(id: number, status: Followup['status']): void {
    this.db.prepare(`UPDATE followups SET status = ? WHERE id = ?`).run(status, id);
  }

  cancelFollowups(subscriberId: number, offerId: number): void {
    this.db
      .prepare(`UPDATE followups SET status = 'cancelled' WHERE subscriber_id = ? AND offer_id = ? AND status = 'pending'`)
      .run(subscriberId, offerId);
  }

  /** Resolved publications of one paid product (all buyers), newest first. */
  productResults(productId: string, limit: number): Publication[] {
    return this.db
      .prepare(`SELECT * FROM publications WHERE product = ? AND status != 'open' ORDER BY resolved_at DESC, id DESC LIMIT ?`)
      .all(productId, limit) as unknown as Publication[];
  }

  // Payment checkouts ---------------------------------------------------------------

  getCheckout(offerId: number, subscriberId: number): Checkout | undefined {
    return this.db
      .prepare(`SELECT * FROM checkouts WHERE offer_id = ? AND subscriber_id = ?`)
      .get(offerId, subscriberId) as Checkout | undefined;
  }

  getCheckoutBySession(sessionId: string): Checkout | undefined {
    return this.db.prepare(`SELECT * FROM checkouts WHERE session_id = ?`).get(sessionId) as Checkout | undefined;
  }

  insertCheckout(c: { provider: string; sessionId: string; offerId: number; subscriberId: number; url: string }): void {
    this.db
      .prepare(`INSERT OR IGNORE INTO checkouts (provider, session_id, offer_id, subscriber_id, url) VALUES (?, ?, ?, ?, ?)`)
      .run(c.provider, c.sessionId, c.offerId, c.subscriberId, c.url);
  }

  setCheckoutStatus(sessionId: string, status: Checkout['status']): void {
    this.db.prepare(`UPDATE checkouts SET status = ? WHERE session_id = ?`).run(status, sessionId);
  }

  /** Pending checkouts younger than 24 h (Kunfupay sessions expire after 24 h). */
  pendingCheckouts(): Checkout[] {
    return this.db
      .prepare(`SELECT * FROM checkouts WHERE status = 'pending' AND created_at > datetime('now', '-1 day') ORDER BY id`)
      .all() as unknown as Checkout[];
  }

  /** Stores a webhook event once. Returns false if this eventId was already received. */
  recordWebhookEvent(eventId: string, provider: string, eventType: string, body: string): boolean {
    const res = this.db
      .prepare(`INSERT OR IGNORE INTO webhook_events (event_id, provider, event_type, body) VALUES (?, ?, ?, ?)`)
      .run(eventId, provider, eventType, body);
    return res.changes > 0;
  }

  // Feedback after a paid pick: stars, then one written message, for the owners only ---------

  /** Opens the request for one paid pick. Null when this member was already asked about it. */
  askFeedback(subscriberId: number, publicationId: number, product: string, result: 'won' | 'lost'): number | null {
    const res = this.db
      .prepare(`INSERT OR IGNORE INTO feedback (subscriber_id, publication_id, product, result) VALUES (?, ?, ?, ?)`)
      .run(subscriberId, publicationId, product, result);
    return res.changes ? Number(res.lastInsertRowid) : null;
  }

  getFeedback(id: number): Feedback | undefined {
    return this.db.prepare(`SELECT * FROM feedback WHERE id = ?`).get(id) as unknown as Feedback | undefined;
  }

  /** The member's stars. They can change them until they have written their message. */
  rateFeedback(id: number, subscriberId: number, stars: number): boolean {
    return (
      this.db.prepare(`UPDATE feedback SET stars = ?, rated_at = datetime('now') WHERE id = ? AND subscriber_id = ? AND text IS NULL`).run(stars, id, subscriberId).changes > 0
    );
  }

  /** The member's message, once, after their stars. */
  writeFeedback(id: number, subscriberId: number, text: string): boolean {
    return this.db.prepare(`UPDATE feedback SET text = ? WHERE id = ? AND subscriber_id = ? AND stars IS NOT NULL AND text IS NULL`).run(text, id, subscriberId).changes > 0;
  }

  /** How buyers answer: asked, rated, wrote a message, and the average of the stars given. */
  feedbackSummary(): { asked: number; rated: number; written: number; average: number | null } {
    const r = this.db
      .prepare(`SELECT COUNT(*) AS asked, COUNT(stars) AS rated, COUNT(text) AS written, AVG(stars) AS average FROM feedback`)
      .get() as { asked: number; rated: number; written: number; average: number | null };
    return { asked: r.asked, rated: r.rated, written: r.written, average: r.average === null ? null : Math.round(r.average * 10) / 10 };
  }

  // Testimonials (real comments from members who agreed to share them) ---------

  setCountry(id: number, country: string): void {
    this.db.prepare(`UPDATE subscribers SET country = ? WHERE id = ?`).run(country, id);
  }

  setRegion(id: number, region: string): void {
    this.db.prepare(`UPDATE subscribers SET region = ? WHERE id = ?`).run(region, id);
  }

  setAwaiting(id: number, awaiting: string | null): void {
    this.db.prepare(`UPDATE subscribers SET awaiting = ? WHERE id = ?`).run(awaiting, id);
  }

  /** Paid picks bought but still waiting for a pick that fits, for more than `minutes`. */
  staleDeliveries(minutes: number, now = new Date()): Array<{ id: number; subscriber_id: number; productId: string; minutes: number }> {
    const rows = this.db.prepare(`SELECT id, subscriber_id, payload, created_at FROM jobs WHERE kind = 'deliver' AND status = 'pending'`).all() as Array<{
      id: number;
      subscriber_id: number;
      payload: string;
      created_at: string;
    }>;
    return rows
      .map((r) => {
        const p = JSON.parse(r.payload) as { productId?: string; since?: number };
        const since = p.since ?? Date.parse(r.created_at.replace(' ', 'T') + 'Z');
        return { id: r.id, subscriber_id: r.subscriber_id, productId: p.productId ?? '?', minutes: Math.floor((now.getTime() - since) / 60_000) };
      })
      .filter((r) => r.minutes >= minutes);
  }

  // Public channel -------------------------------------------------------------------

  /** Free broadcast picks (audience 'all') still open and not yet posted to the channel. */
  channelOwedPicks(): Publication[] {
    return this.db
      .prepare(
        `SELECT p.* FROM publications p WHERE p.audience = 'all' AND p.product = 'free' AND p.status = 'open'
           AND p.published_at > datetime('now', '-1 day')
           AND NOT EXISTS (SELECT 1 FROM channel_posts c WHERE c.publication_id = p.id) ORDER BY p.id`,
      )
      .all() as unknown as Publication[];
  }

  /** Posted picks that now have a result the channel has not seen (up to 3 attempts each). */
  channelOwedResults(): Array<{ publication: Publication; messageId: number }> {
    const rows = this.db
      .prepare(
        `SELECT p.id AS pid, c.message_id AS mid FROM publications p JOIN channel_posts c ON c.publication_id = p.id
         WHERE p.status != 'open' AND c.result_message_id IS NULL AND c.attempts < 3 ORDER BY p.id`,
      )
      .all() as Array<{ pid: number; mid: number }>;
    return rows.map((r) => ({ publication: this.getPublication(r.pid)!, messageId: r.mid }));
  }

  setChannelPost(publicationId: number, messageId: number): void {
    this.db.prepare(`INSERT OR IGNORE INTO channel_posts (publication_id, message_id) VALUES (?, ?)`).run(publicationId, messageId);
  }

  setChannelResult(publicationId: number, messageId: number | null): void {
    this.db.prepare(`UPDATE channel_posts SET result_message_id = ?, attempts = attempts + 1 WHERE publication_id = ?`).run(messageId, publicationId);
  }

  // Support ------------------------------------------------------------------------

  createTicket(t: { subscriberId: number; category: string; text: string; hasMedia: boolean }): number {
    const res = this.db
      .prepare(`INSERT INTO support_tickets (subscriber_id, category, text, has_media) VALUES (?, ?, ?, ?)`)
      .run(t.subscriberId, t.category, t.text, t.hasMedia ? 1 : 0);
    return Number(res.lastInsertRowid);
  }

  getTicket(id: number): SupportTicket | undefined {
    return this.db.prepare(`SELECT * FROM support_tickets WHERE id = ?`).get(id) as SupportTicket | undefined;
  }

  /** Tickets still waiting for an answer, oldest first. */
  openTickets(limit = 20): SupportTicket[] {
    return this.db.prepare(`SELECT * FROM support_tickets WHERE status = 'open' ORDER BY id LIMIT ?`).all(limit) as unknown as SupportTicket[];
  }

  countOpenTickets(): number {
    return (this.db.prepare(`SELECT COUNT(*) AS n FROM support_tickets WHERE status = 'open'`).get() as { n: number }).n;
  }

  answerTicket(id: number, answer: string, by: 'draft' | 'owner' = 'owner'): void {
    this.db
      .prepare(`UPDATE support_tickets SET status = 'answered', answer = ?, answered_by = ?, answered_at = datetime('now') WHERE id = ?`)
      .run(answer, by, id);
  }

  setTicketDraft(id: number, draft: string, escalate: string | null): void {
    this.db.prepare(`UPDATE support_tickets SET draft = ?, draft_escalate = ? WHERE id = ?`).run(draft, escalate, id);
  }

  /** The member's earlier tickets with their answers, newest first (the agent's memory). */
  userTickets(subscriberId: number, limit = 5): SupportTicket[] {
    return this.db
      .prepare(`SELECT * FROM support_tickets WHERE subscriber_id = ? ORDER BY id DESC LIMIT ?`)
      .all(subscriberId, limit) as unknown as SupportTicket[];
  }

  /**
   * Tickets written since `since` (UTC, 'YYYY-MM-DD HH:MM:SS'), oldest first, for the daily review.
   * Member context without names or Telegram ids: language, when they joined, paid purchases, Premium now.
   */
  ticketsSince(since: string, now = new Date()): TicketForReview[] {
    return this.db
      .prepare(
        `SELECT t.id, t.created_at, t.category, t.text, t.has_media, t.status, t.answer, t.answered_by, t.answered_at,
                t.subscriber_id AS member_id, s.external_id, s.bot, s.language, s.created_at AS member_since,
                (SELECT COUNT(*) FROM purchases p WHERE p.subscriber_id = t.subscriber_id AND p.status = 'paid') AS purchases,
                EXISTS (SELECT 1 FROM subscriptions u WHERE u.subscriber_id = t.subscriber_id AND u.ends_at > ?) AS premium
           FROM support_tickets t LEFT JOIN subscribers s ON s.id = t.subscriber_id
          WHERE t.created_at >= ? ORDER BY t.id`,
      )
      .all(now.toISOString(), since) as unknown as TicketForReview[];
  }

  closeTicket(id: number): void {
    this.db.prepare(`UPDATE support_tickets SET status = 'closed' WHERE id = ? AND status = 'open'`).run(id);
  }

  insertTestimonial(t: { subscriberId: number; publicationId: number | null; author: string; text: string }): number {
    const res = this.db
      .prepare(`INSERT INTO testimonials (subscriber_id, publication_id, author, text, consent) VALUES (?, ?, ?, ?, 1)`)
      .run(t.subscriberId, t.publicationId, t.author, t.text);
    return Number(res.lastInsertRowid);
  }

  pendingTestimonials(): Testimonial[] {
    return this.db.prepare(`SELECT * FROM testimonials WHERE approved = 0 ORDER BY id`).all() as unknown as Testimonial[];
  }

  setTestimonialApproved(id: number, approved: 1 | -1): void {
    this.db.prepare(`UPDATE testimonials SET approved = ? WHERE id = ?`).run(approved, id);
  }

  approvedTestimonials(limit: number): Array<Testimonial & { snapshot: string | null }> {
    return this.db
      .prepare(
        `SELECT t.*, p.snapshot FROM testimonials t LEFT JOIN publications p ON p.id = t.publication_id
         WHERE t.approved = 1 AND t.consent = 1 ORDER BY t.id DESC LIMIT ?`,
      )
      .all(limit) as unknown as Array<Testimonial & { snapshot: string | null }>;
  }

  getPublication(id: number): Publication | undefined {
    return this.db.prepare(`SELECT * FROM publications WHERE id = ?`).get(id) as Publication | undefined;
  }

  // Summaries -------------------------------------------------------------------

  /** `destination` = 'user:<id>' for a personal summary. */
  summarySent(lastPublicationId: number, destination = DEST): boolean {
    return !!this.db
      .prepare(`SELECT 1 FROM summaries WHERE destination = ? AND last_publication = ?`)
      .get(destination, lastPublicationId);
  }

  insertSummary(lastPublicationId: number, wins: number, total: number, destination = DEST): void {
    this.db
      .prepare(`INSERT OR IGNORE INTO summaries (destination, last_publication, wins, total) VALUES (?, ?, ?, ?)`)
      .run(destination, lastPublicationId, wins, total);
  }
}
