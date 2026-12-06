import type { Pick } from '../engine/types.js';

/**
 * A member's own order of the picks: a number in [0, 1) that depends only on the member and
 * the pick. Sorting by it gives every member a different, stable shuffle of the same batch
 * (stable matters: a retry or a restart must choose the same picks again, not new ones).
 */
export function memberOrder(subscriberId: number, pickId: string): number {
  let h = 2166136261;
  for (const ch of `${subscriberId}:${pickId}`) {
    h ^= ch.codePointAt(0)!;
    h = Math.imul(h, 16777619);
  }
  h ^= h >>> 15;
  h = Math.imul(h, 2246822507);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

export interface SelectionRules {
  minOdds: number; // inclusive
  count: number;
  minLeadMinutes: number; // skip picks kicking off sooner than this
}

/**
 * v1 rule: odds >= minOdds, kickoff at least minLeadMinutes away, then the
 * `count` picks with the highest confidence. Ties are broken at random.
 */
export function selectPicks(picks: Pick[], rules: SelectionRules, now = Date.now(), random = Math.random): Pick[] {
  const earliest = now + rules.minLeadMinutes * 60_000;
  return picks
    .filter(
      (p) =>
        p.status === 'open' &&
        p.odds >= rules.minOdds &&
        Date.parse(p.kickoffAt) >= earliest &&
        (!p.expiresAt || Date.parse(p.expiresAt) > now), // Metrika: never publish after expiresAt
    )
    .map((p) => ({ p, tie: random() }))
    .sort((a, b) => b.p.confidence - a.p.confidence || a.tie - b.tie)
    .slice(0, rules.count)
    .map(({ p }) => p);
}
