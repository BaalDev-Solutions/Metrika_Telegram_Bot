import type { Pick } from '../engine/types.js';
import type { Product } from './products.js';

/**
 * Units won or lost on a combo product, played as the instructions say:
 * the combo with a low stake (2–5u) and each selection as a single with a high one (8–10u).
 *   single won  → +stake × (odds − 1)     lost → −stake     void → 0
 *   combo       → all won/void (≥1 won) → +stake × (product of won odds − 1)
 *                 any lost → −stake       all void → 0
 */
export interface UnitsBreakdown {
  singles: Array<{ leg: Pick; stake: number; units: number }>;
  combo: { odds: number; stake: number; units: number; status: 'won' | 'lost' | 'void' };
  total: number;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Stake of the combo itself, in whole units: the highest of the product's range (5) at the
 * product's lowest odds, the lowest (2) at its highest odds, in a straight line between.
 */
export function comboStakeFor(product: Product, comboOdds: number): number {
  const [lo, hi] = product.comboStake ?? [2, 5];
  const span = product.maxOdds - product.minOdds;
  const t = span > 0 ? Math.max(0, Math.min(1, (comboOdds - product.minOdds) / span)) : 0;
  return Math.round(hi - t * (hi - lo));
}

/** Leg odds up to this play the highest single stake; above `SINGLE_LOW_FROM`, the lowest. */
const SINGLE_HIGH_UPTO = 1.5;
const SINGLE_LOW_FROM = 1.8;

/** Stake of one selection played as a single: 10 for the safest odds, 8 for the longest, 9 between. */
export function singleStakeFor(product: Product, legOdds: number): number {
  const [lo, hi] = product.singleStake ?? [8, 10];
  if (legOdds <= SINGLE_HIGH_UPTO) return hi;
  if (legOdds > SINGLE_LOW_FROM) return lo;
  return Math.round((lo + hi) / 2);
}

export function comboUnits(legs: Pick[], product: Product): UnitsBreakdown {
  const fullOdds = r2(legs.reduce((o, l) => o * l.odds, 1));
  const comboStake = comboStakeFor(product, fullOdds);
  const singles = legs.map((leg) => {
    const stake = singleStakeFor(product, leg.odds);
    return { leg, stake, units: leg.status === 'won' ? r2(stake * (leg.odds - 1)) : leg.status === 'lost' ? -stake : 0 };
  });
  const anyLost = legs.some((l) => l.status === 'lost');
  const won = legs.filter((l) => l.status === 'won');
  const status: 'won' | 'lost' | 'void' = anyLost ? 'lost' : won.length === 0 ? 'void' : 'won';
  const comboOdds = r2(won.reduce((o, l) => o * l.odds, 1));
  const comboResult = status === 'won' ? r2(comboStake * (comboOdds - 1)) : status === 'lost' ? -comboStake : 0;
  const total = r2(singles.reduce((s, x) => s + x.units, 0) + comboResult);
  return {
    singles,
    combo: { odds: fullOdds, stake: comboStake, units: comboResult, status },
    total,
  };
}

export function fmtUnits(u: number): string {
  return `${u > 0 ? '+' : u < 0 ? '−' : ''}${Math.abs(u).toFixed(2)}u`;
}

/**
 * Units won or lost on any result, played as recommended:
 *   combo product → combo + singles (comboUnits)
 *   paid / free STAKE 10 → 10 units on the pick
 *   free pick → its stake % as units (1.5% = 1.5u)
 */
export function resultUnits(pick: Pick, status: string, product?: Product): number {
  if (pick.legs?.length && product) return comboUnits(pick.legs, product).total;
  const stake = product ? 10 : pick.stakePct;
  return status === 'won' ? r2(stake * (pick.odds - 1)) : status === 'lost' ? -stake : 0;
}
