import type { Pick } from '../engine/types.js';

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
