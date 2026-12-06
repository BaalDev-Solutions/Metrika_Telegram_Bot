import { createHash } from 'node:crypto';
import type { Pick } from '../engine/types.js';

/**
 * Product catalog. Each product says how it is built from engine picks, its price
 * ladder and its rules. Who may get it, and at which price, is decided by Sales.
 *
 *   STAKE 10        one pick, odds 1.60–2.10, €4.99 · 9.99 · 14.99 · 19.99
 *   SAFE SUPERODDS  combo, odds 2.50–4.50,   €19.99 · 24.99 · 29.99
 *   MEGACUOTA       combo, odds 6.00–15.00,  €29.99 · 39.99 · 49.99
 *
 * Combos: bet the combo with a low stake (2–5) and each selection as a
 * single with a high stake (8–10). Losing a paid product offers the guarantee:
 * a free STAKE 10, if the buyer wants it.
 */
export type ProductId = 'stake10' | 'superodds' | 'megacuota' | 'recovery' | 'gift' | 'daily10';

export interface Product {
  id: ProductId;
  name: string;
  type: 'paid' | 'recovery' | 'gift' | 'included';
  kind: 'single' | 'combo';
  /** Price ladder, lowest first (see pricing.ts). The top one is the usual price. */
  prices: number[];
  /** Default price (first rung). */
  price: number;
  currency: 'EUR';
  minOdds: number;
  maxOdds: number;
  /** Single picks: confidence must beat the break-even rate (100 / odds) by this many points. */
  confidenceMargin: number;
  /** Buyers are split across this many equally good picks or combos. */
  groups: number;
  /** Combos: number of selections. */
  minLegs?: number;
  maxLegs?: number;
  /**
   * Combos, [lowest, highest] stake in units. The bigger the odds, the lower the stake:
   * the combo (the biggest odds) is played low, each selection as a single is played high.
   * The exact stake of each bet comes from its odds (see units.ts).
   */
   comboStake?: [number, number];
  singleStake?: [number, number];
  /** Short line under the name on images and offers. */
  tagline: string;
  /** Guarantee shown in the sale; it must match what Sales does after a loss. */
  guarantee?: string;
}

const GUARANTEE = 'Loses? Ask for your FREE STAKE 10';

export const PRODUCTS: Record<ProductId, Product> = {
  stake10: {
    id: 'stake10', name: 'STAKE 10', type: 'paid', kind: 'single',
    prices: [4.99, 9.99, 14.99, 19.99], price: 4.99, currency: 'EUR',
    minOdds: 1.6, maxOdds: 2.1, confidenceMargin: 5, groups: 2,
    tagline: 'Our highest-confidence single pick', guarantee: GUARANTEE,
  },
  superodds: {
    id: 'superodds', name: 'SAFE SUPERODDS', type: 'paid', kind: 'combo',
    prices: [19.99, 24.99, 29.99], price: 19.99, currency: 'EUR',
    minOdds: 2.5, maxOdds: 4.5, confidenceMargin: 0, groups: 2, minLegs: 2, maxLegs: 4,
    comboStake: [2, 5], singleStake: [8, 10],
    tagline: 'Big odds, low risk: combo + high-stake singles', guarantee: GUARANTEE,
  },
  megacuota: {
    id: 'megacuota', name: 'MEGACUOTA', type: 'paid', kind: 'combo',
    prices: [29.99, 39.99, 49.99], price: 29.99, currency: 'EUR',
    minOdds: 6, maxOdds: 15, confidenceMargin: 0, groups: 2, minLegs: 3, maxLegs: 5,
    comboStake: [2, 5], singleStake: [8, 10],
    tagline: 'Huge odds: combo + high-stake singles', guarantee: GUARANTEE,
  },
  recovery: {
    id: 'recovery', name: 'STAKE 10 · FREE', type: 'recovery', kind: 'single',
    prices: [0], price: 0, currency: 'EUR',
    minOdds: 1.6, maxOdds: 2.1, confidenceMargin: 5, groups: 2,
    tagline: 'Your guarantee',
  },
  daily10: {
    id: 'daily10', name: 'STAKE 10 · PREMIUM', type: 'included', kind: 'single',
    prices: [0], price: 0, currency: 'EUR',
    minOdds: 1.6, maxOdds: 2.1, confidenceMargin: 5, groups: 2,
    tagline: 'Your daily STAKE 10, included in Premium',
  },
  gift: {
    id: 'gift', name: 'STAKE 10 · GIFT', type: 'gift', kind: 'single',
    prices: [0], price: 0, currency: 'EUR',
    minOdds: 1.6, maxOdds: 2.1, confidenceMargin: 5, groups: 2,
    tagline: 'Thanks for inviting your friends',
  },
};

export const PAID_PRODUCTS: ProductId[] = ['stake10', 'superodds', 'megacuota'];

export function getProduct(id: string): Product | undefined {
  return PRODUCTS[id as ProductId];
}

/** A pick can still be bet on: open, kicks off in more than 30 min, not expired. */
export function isOpenPick(p: Pick, now = Date.now()): boolean {
  return p.status === 'open' && Date.parse(p.kickoffAt) > now + 30 * 60_000 && (!p.expiresAt || Date.parse(p.expiresAt) > now);
}

/** Single products: the `groups` best eligible picks, best first. */
export function productCandidates(product: Product, picks: Pick[], now = Date.now()): Pick[] {
  return picks
    .filter(
      (p) =>
        !p.legs &&
        isOpenPick(p, now) &&
        p.odds >= product.minOdds &&
        p.odds <= product.maxOdds &&
        p.confidence >= 100 / p.odds + product.confidenceMargin,
    )
    .sort((a, b) => b.confidence - a.confidence)
    .slice(0, product.groups);
}

/** Short stable id for a combo (fits in Telegram's 64-byte button data). */
export function comboId(legs: Pick[]): string {
  return 'cmb-' + createHash('sha1').update(legs.map((l) => l.id).sort().join('|')).digest('hex').slice(0, 12);
}

/** A combo as a Pick: combined odds, combined probability, earliest kickoff. */
export function makeCombo(legs: Pick[]): Pick {
  const odds = Math.round(legs.reduce((o, l) => o * l.odds, 1) * 100) / 100;
  const prob = legs.reduce((p, l) => p * (l.confidence / 100), 1);
  const first = legs.reduce((a, b) => (Date.parse(a.kickoffAt) <= Date.parse(b.kickoffAt) ? a : b));
  const expires = legs.map((l) => l.expiresAt).filter(Boolean).sort()[0];
  return {
    id: comboId(legs),
    sport: 'combo',
    league: [...new Set(legs.map((l) => l.league))].join(' · '),
    market: 'Combo',
    selection: `${legs.length} selections`,
    homeTeam: legs.map((l) => l.homeTeam).join(' / '),
    awayTeam: legs.map((l) => l.awayTeam).join(' / '),
    kickoffAt: first.kickoffAt,
    expiresAt: expires,
    odds,
    confidence: Math.round(prob * 1000) / 10,
    stakePct: 1,
    operator: legs[0]!.operator,
    analysis: '',
    status: 'open',
    legs,
  };
}

/**
 * Combo products: the `groups` best combos whose combined odds fit the product.
 * Uses ready-made engine combos first, then builds its own from single picks
 * (one selection per match, highest combined probability).
 */
export function comboCandidates(product: Product, engineCombos: Pick[], picks: Pick[], now = Date.now()): Pick[] {
  const fits = (c: Pick) =>
    c.odds >= product.minOdds &&
    c.odds <= product.maxOdds &&
    (c.legs?.length ?? 0) >= (product.minLegs ?? 2) &&
    (c.legs?.length ?? 0) <= (product.maxLegs ?? 5) &&
    (c.legs ?? []).every((l) => isOpenPick(l, now));
  const ready = engineCombos.filter(fits);

  // Own combos: best picks by confidence, one per match, every subset of allowed size.
  const seen = new Set<string>();
  const pool = picks
    .filter((p) => !p.legs && isOpenPick(p, now) && p.odds >= 1.25)
    .sort((a, b) => b.confidence - a.confidence)
    .filter((p) => {
      const match = `${p.homeTeam}|${p.awayTeam}`;
      if (seen.has(match)) return false;
      seen.add(match);
      return true;
    })
    .slice(0, 9);
  const built: Pick[] = [];
  const walk = (start: number, chosen: Pick[]) => {
    if (chosen.length >= (product.minLegs ?? 2)) {
      const c = makeCombo(chosen);
      if (fits(c)) built.push(c);
    }
    if (chosen.length === (product.maxLegs ?? 5)) return;
    for (let i = start; i < pool.length; i++) walk(i + 1, [...chosen, pool[i]!]);
  };
  walk(0, []);

  const byId = new Map<string, Pick>();
  for (const c of [...ready, ...built]) byId.set(c.id, c);
  return [...byId.values()].sort((a, b) => b.confidence - a.confidence).slice(0, product.groups);
}

export function formatPrice(price: number, currency: string): string {
  return currency === 'EUR' ? `€${price.toFixed(2)}` : `${price.toFixed(2)} ${currency}`;
}

/** Whole-number discount of `price` against `reference`, or null when there is none. */
export function discountPct(reference: number | undefined, price: number): number | null {
  if (!reference || price >= reference) return null;
  return Math.round((1 - price / reference) * 100);
}

/** The usual price shown struck through: the top of the product's price ladder. */
export function usualPrice(product: Product): number | undefined {
  return product.prices.length > 1 ? product.prices.at(-1) : undefined;
}
