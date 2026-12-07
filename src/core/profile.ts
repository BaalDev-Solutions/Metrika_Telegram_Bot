import type { Repo, Subscriber } from '../db/repo.js';
import type { Pick } from '../engine/types.js';
import { getProduct } from './products.js';
import { computeStats } from './stats.js';
import { STAGES } from './funnel.js';
import { resultUnits } from './units.js';

/**
 * Everything we know about one account, built from the database: identity, activity,
 * betting record, units, follow behaviour, sales funnel, guarantees and invites.
 * History from before the event log existed still counts (picks, results, offers, purchases).
 */
export interface UserProfile {
  sub: Subscriber;
  daysSinceJoin: number;
  lastSeen: string | null;
  /** Hours of the day (UTC) with the most activity, best first. */
  activeHours: number[];
  record: { wins: number; losses: number; draws: number; rate: number; run: number; best: number; open: number };
  /** Units won or lost if every pick was played as recommended. */
  units: { total: number; free: number; paid: number };
  /** Favourite markets and leagues among the picks the user said they would play. */
  follows: { in: number; skip: number; markets: string[]; leagues: string[] };
  funnel: { offers: number; bought: number; declined: number; expired: number; conversion: number };
  spent: { total: number; currency: string; purchases: number; byProduct: Record<string, number>; firstAt: string | null; lastAt: string | null };
  guarantees: { offered: number; claimed: number };
  premium: { activeUntil: string | null; plans: number; days: number };
  referrals: { joined: number; gifts: number; invitedBy: number | null };
  activity: { commands: Record<string, number>; taps: number; messages: number; shares: number; lastMessages: string[] };
  /** Short labels that describe the user at a glance. */
  tags: string[];
}

const top = (counts: Map<string, number>, n: number) =>
  [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([k]) => k);

export function buildProfile(repo: Repo, sub: Subscriber, now = Date.now()): UserProfile {
  const pubs = repo.userPublications(sub.id);
  const resolved = pubs.filter((p) => p.status !== 'open');
  const stats = computeStats(resolved);

  // Units, played as recommended (combos need each leg's result).
  let free = 0;
  let paid = 0;
  const byPick = new Map<string, Pick>();
  for (const p of pubs) {
    const snap = JSON.parse(p.snapshot) as Pick;
    byPick.set(p.pick_id, snap);
    if (p.status === 'open') continue;
    const legs = snap.legs?.length ? repo.legStatuses(p.id) : null;
    const pick: Pick = legs ? { ...snap, legs: snap.legs!.map((l) => ({ ...l, status: (legs.get(l.id) ?? 'open') as Pick['status'] })) } : snap;
    const product = p.product === 'free' ? undefined : getProduct(p.product);
    const u = resultUnits(pick, p.status, product);
    if (p.product === 'free') free += u;
    else paid += u;
  }
  const r2 = (n: number) => Math.round(n * 100) / 100;

  // Behaviour from the event log.
  const events = repo.userEvents(sub.id);
  const hours = new Map<string, number>();
  const commands: Record<string, number> = {};
  const votes = new Map<string, string>(); // pickId → latest vote
  const lastMessages: string[] = [];
  let taps = 0;
  let messages = 0;
  let shares = 0;
  for (const e of [...events].reverse()) {
    const data = JSON.parse(e.data) as Record<string, any>;
    if (e.type.startsWith('user.')) {
      const h = e.created_at.slice(11, 13);
      hours.set(h, (hours.get(h) ?? 0) + 1);
    }
    if (e.type === 'user.command') commands[data.command] = (commands[data.command] ?? 0) + 1;
    else if (e.type === 'user.tap') taps++;
    else if (e.type === 'user.message') {
      messages++;
      lastMessages.push(String(data.text ?? ''));
    } else if (e.type === 'pick.vote') votes.set(String(data.pickId), String(data.vote));
    else if (e.type === 'share.opened') shares++;
  }
  const markets = new Map<string, number>();
  const leagues = new Map<string, number>();
  let inCount = 0;
  let skip = 0;
  for (const [pickId, vote] of votes) {
    if (vote !== 'like') {
      skip++;
      continue;
    }
    inCount++;
    const pick = byPick.get(pickId);
    if (!pick) continue;
    const market = pick.marketFamily ?? pick.market;
    markets.set(market, (markets.get(market) ?? 0) + 1);
    leagues.set(pick.league, (leagues.get(pick.league) ?? 0) + 1);
  }

  const offers = repo.userOffers(sub.id);
  const bought = offers.filter((o) => o.outcome === 'bought').length;
  const declined = offers.filter((o) => o.outcome === 'no').length;
  const expired = offers.filter((o) => o.outcome === 'expired').length;
  const decided = bought + declined + expired;

  const purchases = repo.userPurchases(sub.id);
  const byProduct: Record<string, number> = {};
  for (const p of purchases) byProduct[p.product_id] = (byProduct[p.product_id] ?? 0) + 1;
  const total = r2(purchases.reduce((s, p) => s + p.amount, 0));

  const daysSinceJoin = Math.floor((now - Date.parse(sub.created_at.replace(' ', 'T') + 'Z')) / 86_400_000);
  const lastSeen = sub.last_seen_at;
  const idleDays = lastSeen ? Math.floor((now - Date.parse(lastSeen.replace(' ', 'T') + 'Z')) / 86_400_000) : null;

  const subs = repo.userSubscriptions(sub.id);
  const tags: string[] = [];
  if (sub.stage !== null && sub.stage !== undefined && STAGES[sub.stage]) tags.push(`stage ${sub.stage} · ${STAGES[sub.stage]!.name}`);
  if (sub.status === 'blocked') tags.push('blocked');
  if (repo.activeSubscription(sub.id)) tags.push('PREMIUM');
  else if (subs.length) tags.push('ex-Premium');
  if (purchases.length === 0) tags.push(offers.length ? 'offered, never bought' : 'free user');
  else if (purchases.length === 1) tags.push('first-time buyer');
  else tags.push('repeat buyer');
  if (stats.run >= 3) tags.push(`on a ${stats.run}-win run`);
  if (idleDays !== null && idleDays >= 7) tags.push(`quiet for ${idleDays} days`);
  if (inCount + skip >= 5) tags.push(inCount / (inCount + skip) >= 0.6 ? 'follows most picks' : 'follows few picks');
  if (repo.qualifiedReferrals(sub.id) > 0) tags.push('brings friends');
  if (declined >= 2 && bought === 0) tags.push('says no to offers');
  if (sub.is_premium) tags.push('Telegram Premium');

  return {
    sub,
    daysSinceJoin,
    lastSeen,
    activeHours: top(hours, 3).map(Number),
    record: { wins: stats.wins, losses: stats.losses, draws: stats.draws, rate: stats.rate, run: stats.run, best: stats.best, open: pubs.length - resolved.length },
    units: { total: r2(free + paid), free: r2(free), paid: r2(paid) },
    follows: { in: inCount, skip, markets: top(markets, 3), leagues: top(leagues, 3) },
    funnel: { offers: offers.length, bought, declined, expired, conversion: decided ? Math.round((bought / decided) * 100) : 0 },
    spent: {
      total,
      currency: purchases[0]?.currency ?? 'EUR',
      purchases: purchases.length,
      byProduct,
      firstAt: purchases[0]?.created_at ?? null,
      lastAt: purchases.at(-1)?.created_at ?? null,
    },
    guarantees: repo.userGuarantees(sub.id),
    premium: {
      activeUntil: repo.activeSubscription(sub.id)?.ends_at ?? null,
      plans: subs.length,
      days: Math.round(subs.reduce((d, x) => d + (Date.parse(x.ends_at) - Date.parse(x.starts_at)) / 86_400_000, 0)),
    },
    referrals: { joined: repo.qualifiedReferrals(sub.id), gifts: repo.referralGifts(sub.id), invitedBy: sub.referred_by },
    activity: { commands, taps, messages, shares, lastMessages: lastMessages.slice(-3) },
    tags,
  };
}
