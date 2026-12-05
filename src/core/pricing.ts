/**
 * STAKE 10 pricing policy (test prices): the price depends on the user's own history
 * and on the odds of the pick they are buying.
 *
 *   first purchase                      → lowest price, always (we want them to try)
 *   bought before                       → tier 1
 *   their paid picks: ≥ 3 wins in a row → tier 2
 *   their paid picks: ≥ 5 wins in a row → tier 3
 *   pick odds ≥ highOdds                → one tier up (not on the first purchase)
 *   price = prices[tier], tier kept within the list
 */
export interface PricingPolicy {
  /** Price levels, lowest first. */
  prices: number[];
  /** User's own paid win run needed for tier 2, 3, ... */
  streakTiers: number[];
  /** Pick odds at or above this add one tier. */
  highOdds: number;
}

export const STAKE10_PRICING: PricingPolicy = {
  prices: [4.99, 9.99, 14.99, 19.99],
  streakTiers: [3, 5],
  highOdds: 1.9,
};

/** Price ladder per paid product (first purchase of that product → lowest). */
export const PRICING: Record<string, PricingPolicy> = {
  stake10: STAKE10_PRICING,
  superodds: { prices: [19.99, 24.99, 29.99], streakTiers: [3], highOdds: Infinity },
  megacuota: { prices: [29.99, 39.99, 49.99], streakTiers: [3], highOdds: Infinity },
};

export interface PricingInput {
  /** Paid purchases of this product this user made before. */
  purchases: number;
  /** Consecutive wins on this user's paid picks. */
  userRun: number;
  /** Odds of the pick reserved for this offer, if known. */
  odds?: number;
}

export interface PriceDecision {
  price: number;
  tier: number;
  reason: string;
}

export function choosePrice(input: PricingInput, policy: PricingPolicy = STAKE10_PRICING): PriceDecision {
  const top = policy.prices.length - 1;
  if (input.purchases === 0) {
    return { price: policy.prices[0]!, tier: 0, reason: 'first purchase' };
  }
  let tier = 1 + policy.streakTiers.filter((min) => input.userRun >= min).length;
  const reasons = [`bought ${input.purchases}×`, `user run ${input.userRun}`];
  if (input.odds !== undefined && input.odds >= policy.highOdds) {
    tier += 1;
    reasons.push(`high odds @${input.odds.toFixed(2)}`);
  }
  tier = Math.max(0, Math.min(top, tier));
  return { price: policy.prices[tier]!, tier, reason: reasons.join(', ') };
}
