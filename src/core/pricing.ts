/**
 * STAKE 10 pricing policy: the price follows the strength of the streak and the demand.
 *
 *   tier from the streak:  4–5 wins → 0 · 6–7 → 1 · 8–9 → 2 · 10+ → 3
 *   demand adjustment:     last offer bought by ≥ 20% of the users it was shown to → +1
 *                          bought by < 5% → −1
 *   price = prices[tier], tier kept within the list
 *
 * Demand is real: the share of users who bought the last closed offer of the product,
 * counted only once at least 10 users saw it. Not enough data = no adjustment.
 */
export interface PricingPolicy {
  /** Price levels, lowest first. */
  prices: number[];
  /** Minimum win run for tier 1, 2, 3, ... (tier 0 below the first value). */
  streakTiers: number[];
  /** Share of users who bought that counts as high demand (+1 tier). */
  highDemand: number;
  /** Share of users who bought that counts as low demand (−1 tier). */
  lowDemand: number;
  /** Users who must have seen an offer before its demand counts. */
  minShown: number;
}

export const STAKE10_PRICING: PricingPolicy = {
  prices: [4.99, 9.99, 14.99, 19.99],
  streakTiers: [6, 8, 10],
  highDemand: 0.2,
  lowDemand: 0.05,
  minShown: 10,
};

export interface PriceDecision {
  price: number;
  tier: number;
  reason: string;
}

/** `demand` = share of users who bought (0–1), or null when there is not enough data. */
export function choosePrice(run: number, demand: number | null, policy: PricingPolicy = STAKE10_PRICING): PriceDecision {
  const streakTier = policy.streakTiers.filter((min) => run >= min).length;
  let tier = streakTier;
  let demandNote = 'no demand data';
  if (demand !== null) {
    if (demand >= policy.highDemand) {
      tier += 1;
      demandNote = `high demand ${Math.round(demand * 100)}%`;
    } else if (demand < policy.lowDemand) {
      tier -= 1;
      demandNote = `low demand ${Math.round(demand * 100)}%`;
    } else {
      demandNote = `normal demand ${Math.round(demand * 100)}%`;
    }
  }
  tier = Math.max(0, Math.min(policy.prices.length - 1, tier));
  return { price: policy.prices[tier]!, tier, reason: `run ${run} → tier ${streakTier}, ${demandNote} → tier ${tier}` };
}
