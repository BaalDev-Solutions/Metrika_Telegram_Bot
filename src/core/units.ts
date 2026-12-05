import type { Pick } from '../engine/types.js';
import type { Product } from './products.js';

/**
 * Units won or lost on a combo product, played as the instructions say:
 * the combo with `comboStakeUnits` and each selection as a single with `singleStakeUnits`.
 *   single won  → +stake × (odds − 1)     lost → −stake     void → 0
 *   combo       → all won/void (≥1 won) → +stake × (product of won odds − 1)
 *                 any lost → −stake       all void → 0
 */
export interface UnitsBreakdown {
  singles: Array<{ leg: Pick; units: number }>;
  combo: { odds: number; stake: number; units: number; status: 'won' | 'lost' | 'void' };
  total: number;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export function comboUnits(legs: Pick[], product: Product): UnitsBreakdown {
  const single = product.singleStakeUnits ?? 10;
  const comboStake = product.comboStakeUnits ?? 1;
  const singles = legs.map((leg) => ({
    leg,
    units: leg.status === 'won' ? r2(single * (leg.odds - 1)) : leg.status === 'lost' ? -single : 0,
  }));
  const anyLost = legs.some((l) => l.status === 'lost');
  const won = legs.filter((l) => l.status === 'won');
  const status: 'won' | 'lost' | 'void' = anyLost ? 'lost' : won.length === 0 ? 'void' : 'won';
  const comboOdds = r2(won.reduce((o, l) => o * l.odds, 1));
  const comboResult = status === 'won' ? r2(comboStake * (comboOdds - 1)) : status === 'lost' ? -comboStake : 0;
  const total = r2(singles.reduce((s, x) => s + x.units, 0) + comboResult);
  return {
    singles,
    combo: { odds: r2(legs.reduce((o, l) => o * l.odds, 1)), stake: comboStake, units: comboResult, status },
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
