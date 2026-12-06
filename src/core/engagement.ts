import type { EventRow, Repo, Subscriber } from '../db/repo.js';

/**
 * Engagement: how much a member actually uses the bot, from what they do (Telegram does not
 * tell a bot whether a message was read). Every action adds points; points lose half their
 * value every 7 days, so someone who was active a month ago and is silent now drops by
 * themselves. The four parts say why a member is engaged.
 *
 * Shown to owners (/user, /admin → Engagement). It does not change what the bot sends yet.
 */
export type Level = 'new' | 'hot' | 'warm' | 'cold' | 'dormant';

export interface Engagement {
  /** 0–100. */
  score: number;
  level: Level;
  parts: { attention: number; betting: number; buying: number; recommending: number };
  /** Days since the member's last action (null: never acted). */
  idleDays: number | null;
  /** Score now minus the score 7 days ago: positive = warming up. */
  trend: number;
  /** "I won too!" taps, all time. */
  wonToo: number;
}

type Part = keyof Engagement['parts'];

/** Points per action and the part it belongs to. `yes`-only events are checked in `pointsOf`. */
const WEIGHTS: Record<string, { part: Part; points: number }> = {
  'user.tap': { part: 'attention', points: 1 },
  'user.command': { part: 'attention', points: 2 },
  'user.message': { part: 'attention', points: 1 },
  'support.ticket': { part: 'attention', points: 2 },
  'pick.vote': { part: 'betting', points: 3 },
  'pick.won_too': { part: 'betting', points: 6 },
  'interest.answered': { part: 'buying', points: 4 },
  purchase: { part: 'buying', points: 15 },
  'subscription.started': { part: 'buying', points: 15 },
  'share.opened': { part: 'recommending', points: 4 },
  'referral.joined': { part: 'recommending', points: 8 },
};

const HALF_LIFE_DAYS = 7;
const DAY = 86_400_000;
export const LEVEL_ICON: Record<Level, string> = { new: '🌱', hot: '🔥', warm: '🙂', cold: '🧊', dormant: '💤' };

function pointsOf(e: EventRow): { part: Part; points: number } | null {
  const w = WEIGHTS[e.type];
  if (!w) return null;
  if (e.type === 'pick.vote' || e.type === 'interest.answered') {
    const d = JSON.parse(e.data) as { vote?: string; yes?: boolean };
    if (d.vote === 'dislike') return { part: w.part, points: 1 }; // still read the pick
    if (e.type === 'interest.answered' && !d.yes) return { part: 'attention', points: 1 };
  }
  return w;
}

const ts = (sqlite: string) => Date.parse(sqlite.replace(' ', 'T') + 'Z');
/** Raw points → 0–100, flattening at the top: 30 raw points ≈ 53, 60 ≈ 78, 120 ≈ 95. */
const toScore = (raw: number) => Math.min(100, Math.round(100 * (1 - Math.exp(-raw / 40))));

function rawAt(events: EventRow[], at: number): { total: number; parts: Engagement['parts'] } {
  const parts = { attention: 0, betting: 0, buying: 0, recommending: 0 };
  for (const e of events) {
    const t = ts(e.created_at);
    if (t > at) continue;
    const p = pointsOf(e);
    if (!p) continue;
    parts[p.part] += p.points * 0.5 ** ((at - t) / (HALF_LIFE_DAYS * DAY));
  }
  return { total: parts.attention + parts.betting + parts.buying + parts.recommending, parts };
}

export function engagementOf(repo: Repo, sub: Subscriber, now = Date.now()): Engagement {
  const events = repo.userEvents(sub.id);
  const cur = rawAt(events, now);
  const score = toScore(cur.total);
  const acted = events.filter((e) => e.type.startsWith('user.')).map((e) => ts(e.created_at));
  const last = acted.length ? Math.max(...acted) : sub.last_seen_at ? ts(sub.last_seen_at) : null;
  const idleDays = last === null ? null : Math.floor((now - last) / DAY);
  const ageDays = (now - ts(sub.created_at)) / DAY;
  const level: Level =
    ageDays < 3 ? 'new' : (idleDays ?? ageDays) >= 7 || score < 15 ? 'dormant' : score >= 70 ? 'hot' : score >= 40 ? 'warm' : 'cold';
  const r = (n: number) => Math.round(n);
  return {
    score,
    level,
    parts: { attention: r(cur.parts.attention), betting: r(cur.parts.betting), buying: r(cur.parts.buying), recommending: r(cur.parts.recommending) },
    idleDays,
    trend: score - toScore(rawAt(events, now - 7 * DAY).total),
    wonToo: events.filter((e) => e.type === 'pick.won_too').length,
  };
}

/** Every active member with their engagement, most engaged first. */
export function engagementBoard(repo: Repo, now = Date.now()): Array<{ sub: Subscriber; e: Engagement }> {
  return repo
    .allSubscribers()
    .filter((s) => s.status === 'active' && s.language)
    .map((sub) => ({ sub, e: engagementOf(repo, sub, now) }))
    .sort((a, b) => b.e.score - a.e.score);
}
