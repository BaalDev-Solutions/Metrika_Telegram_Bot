import type { Repo } from '../db/repo.js';

/**
 * The funnel (owner, 2026-12-07): every member is in one of these stages, and each stage says
 * what we should be doing with them. Stage 0 is before the funnel: imported, not activated yet.
 */
export const STAGES: ReadonlyArray<{ id: number; name: string; action: string }> = [
  { id: 0, name: 'Not activated', action: 'activate them (/activate)' },
  { id: 1, name: 'Watching', action: 'push them to bet and interact' },
  { id: 2, name: 'Places free bets', action: 'keep them betting until they win' },
  { id: 3, name: 'Free winner', action: 'push them to buy when they are happy enough' },
  { id: 4, name: 'New buyer', action: 'their first paid pick is still open' },
  { id: 5, name: 'Happy new buyer', action: 'push them to buy again' },
  { id: 6, name: 'Disappointed new buyer', action: 'make them win and trust us again' },
  { id: 7, name: 'Happy repeat buyer', action: 'push them toward higher-priced products' },
  { id: 8, name: 'Disappointed repeat buyer', action: 'make them win and trust us again' },
  { id: 9, name: 'Super buyer', action: 'loyal customer: take care of him' },
  { id: 10, name: 'Super disappointed', action: 'free picks to win him back, other services' },
];

/** A super buyer: Premium he pays for, or this many purchases. */
export const SUPER_BUYER_PURCHASES = 3;

export interface FunnelFacts {
  /** Picks the member said they would play ("👍 La juego"). */
  bets: number;
  /** How many of those won (or they tapped "I won too"). */
  betWins: number;
  /** Paid purchases: one-off products and paid Premium periods. */
  purchases: number;
  /** Has Premium they pay for, active now. */
  premium: boolean;
  /** Results of their paid picks, newest first ('won' | 'lost'). */
  paid: string[];
}

/**
 * The stage a member is in. The rules, in order:
 *   never bought → 1 watching · 2 said they bet · 3 a bet of theirs won
 *   bought twice or more and the last two paid picks lost → 10 super disappointed
 *   pays Premium, or 3+ purchases → 9 super buyer
 *   bought twice or more → 8 if the last paid pick lost, else 7
 *   bought once → 5 if the paid pick won, 6 if it lost, 4 while it is open
 */
export function stageOf(f: FunnelFacts): number {
  if (f.purchases === 0) return f.bets === 0 ? 1 : f.betWins > 0 ? 3 : 2;
  const [last, before] = f.paid;
  const repeat = f.purchases >= 2;
  if (repeat && last === 'lost' && before === 'lost') return 10;
  if (f.premium || f.purchases >= SUPER_BUYER_PURCHASES) return 9;
  if (repeat) return last === 'lost' ? 8 : 7;
  return last === 'won' ? 5 : last === 'lost' ? 6 : 4;
}

export interface FunnelOverview {
  /** Members in each stage (index = stage id), counting only those still in the bot. */
  stages: number[];
  /** Left the bot (blocked it or sent /stop), and how many of those had bought. */
  left: number;
  leftBuyers: number;
  /** Moves between stages today (UTC), e.g. from 2 to 3. */
  movesToday: Array<{ from: number; to: number; n: number }>;
}

/**
 * Works out every member's stage from what the bot has recorded, stores the ones that
 * changed (counting each move for the day) and returns the picture of the funnel.
 * Cheap enough to run every few minutes with tens of thousands of members.
 */
export function refreshFunnel(repo: Repo, now = new Date()): FunnelOverview {
  const f = repo.funnelFacts(now);
  const stages = STAGES.map(() => 0);
  let left = 0;
  let leftBuyers = 0;
  const changes: Array<{ id: number; from: number | null; to: number }> = [];
  for (const m of f.members) {
    const bet = f.bets.get(m.id);
    const wonToo = f.wonToo.has(m.id);
    const stage =
      m.language === null
        ? 0
        : stageOf({
            bets: Math.max(bet?.bets ?? 0, wonToo ? 1 : 0),
            betWins: (bet?.wins ?? 0) + (wonToo ? 1 : 0),
            purchases: f.purchases.get(m.id) ?? 0,
            premium: f.premium.has(m.id),
            paid: f.paidResults.get(m.id) ?? [],
          });
    if (stage !== m.stage) changes.push({ id: m.id, from: m.stage, to: stage });
    if (m.status === 'active') stages[stage]!++;
    else {
      left++;
      if (stage >= 4) leftBuyers++;
    }
  }
  const day = now.toISOString().slice(0, 10);
  repo.applyStages(changes, day);
  return { stages, left, leftBuyers, movesToday: repo.funnelMoves(day) };
}

const n = (v: number) => v.toLocaleString('en-US');

/** The funnel as the owner reads it in Telegram (/funnel): members per stage, who left, today's moves. */
export function funnelMessage(o: FunnelOverview): string {
  const inFunnel = o.stages.slice(1).reduce((a, b) => a + b, 0);
  const pct = (v: number) => (inFunnel && v ? ` (${((v / inFunnel) * 100).toFixed(v / inFunnel < 0.1 ? 1 : 0)}%)` : '');
  const line = (id: number) => `${id} · ${STAGES[id]!.name}: <b>${n(o.stages[id]!)}</b>${pct(o.stages[id]!)}`;
  const activated = o.movesToday.filter((m) => m.from === 0).reduce((a, m) => a + m.n, 0);
  const moves = o.movesToday.filter((m) => m.from !== 0).map((m) => `${m.from}→${m.to}: <b>${n(m.n)}</b>`);
  return [
    `🧭 <b>FUNNEL</b> · ${n(inFunnel)} members`,
    '',
    '<b>Free</b>',
    ...[1, 2, 3].map(line),
    '',
    '<b>Buyers</b>',
    ...[4, 5, 6, 7, 8, 9, 10].map(line),
    '',
    `Not activated yet: ${n(o.stages[0]!)}`,
    `Left the bot: ${n(o.left)} · buyers lost: ${n(o.leftBuyers)}`,
    '',
    '<b>Today</b>',
    ...(activated || moves.length ? [...(activated ? [`Activated: <b>${n(activated)}</b>`] : []), ...(moves.length ? [moves.join(' · ')] : [])] : ['No moves yet.']),
  ].join('\n');
}

/** One line for the daily report. */
export function funnelLine(o: FunnelOverview): string {
  const s = o.stages;
  const happy = s[5]! + s[7]! + s[9]!;
  const disappointed = s[6]! + s[8]! + s[10]!;
  return `🧭 Funnel: watching <b>${n(s[1]!)}</b> · betting <b>${n(s[2]!)}</b> · free winners <b>${n(s[3]!)}</b> · buyers <b>${n(s[4]! + happy + disappointed)}</b> (happy ${n(happy)} · disappointed ${n(disappointed)}) · /funnel`;
}
