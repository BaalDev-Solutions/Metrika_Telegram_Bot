import type { Pick } from '../engine/types.js';

/**
 * Product catalog (blueprint: Products). Each product says how it is built from
 * engine picks and what it costs. Who may get it is decided by the Sales service.
 */
export interface Product {
  id: 'stake10' | 'recovery';
  name: string;
  type: 'paid' | 'recovery';
  price: number;
  currency: 'EUR';
  minOdds: number;
  maxOdds: number;
  /** Confidence must beat the break-even rate (100 / odds) by at least this many points. */
  confidenceMargin: number;
  /** Buyers are split across this many equally good picks. */
  groups: number;
  /**
   * Regular (public) price the discount is measured against. It must be a price really
   * charged: the price of this product on metrika.tips. Telegram members get it cheaper.
   */
  regularPrice?: number;
  /** Guarantee shown in the sale. Must match what the bot does after a loss (Sales.onResolved). */
  guarantee?: string;
}

export const PRODUCTS: Record<Product['id'], Product> = {
  stake10: {
    id: 'stake10',
    name: 'STAKE 10',
    type: 'paid',
    price: 14.99,
    currency: 'EUR',
    minOdds: 1.6,
    maxOdds: 2.1,
    confidenceMargin: 5,
    groups: 2,
    // Public price on metrika.tips (PUBLIC_PRICE_STAKE10). Empty = no discount line.
    regularPrice: Number(process.env.PUBLIC_PRICE_STAKE10) || undefined,
    guarantee: 'Loses? Your next STAKE 10 is FREE',
  },
  recovery: {
    id: 'recovery',
    name: 'STAKE 10 · FREE',
    type: 'recovery',
    price: 0,
    currency: 'EUR',
    minOdds: 1.6,
    maxOdds: 2.1,
    confidenceMargin: 5,
    groups: 2,
  },
};

/** The `groups` best eligible picks for a product, best first. */
export function productCandidates(product: Product, picks: Pick[], now = Date.now()): Pick[] {
  return picks
    .filter(
      (p) =>
        p.status === 'open' &&
        Date.parse(p.kickoffAt) > now + 30 * 60_000 &&
        p.odds >= product.minOdds &&
        p.odds <= product.maxOdds &&
        p.confidence >= 100 / p.odds + product.confidenceMargin,
    )
    .sort((a, b) => b.confidence - a.confidence)
    .slice(0, product.groups);
}

export function formatPrice(price: number, currency: string): string {
  return currency === 'EUR' ? `€${price.toFixed(2)}` : `${price.toFixed(2)} ${currency}`;
}

/** Whole-number discount against the regular price, or null when there is none. */
export function discountPct(product: Product, price: number): number | null {
  if (!product.regularPrice || price >= product.regularPrice) return null;
  return Math.round((1 - price / product.regularPrice) * 100);
}
