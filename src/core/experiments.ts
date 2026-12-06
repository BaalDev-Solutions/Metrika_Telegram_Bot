import { PLAYBOOKS } from './playbooks.js';
import { PRICING } from './pricing.js';

/**
 * Sales experiments (A/B tests). Every offer shown to a user gets one variant of each
 * experiment; the outcome (bought / no / expired) is recorded per variant.
 *
 *   mode 'ab'     — fixed equal split: a clean comparison, decide by reading /sales.
 *   mode 'bandit' — the agent shifts traffic to what works (Thompson sampling), still
 *                   trying the others now and then.
 *   mode 'rule'   — a business rule decides (e.g. pricing.ts); results are still
 *                   recorded per variant so /sales shows how each one sells.
 *
 * `goal: 'revenue'` makes the bandit compare expected revenue (conversion × price)
 * instead of conversion, so a cheaper price only wins if it brings in more money.
 * Add, edit or retire variants here; a retired variant just stops being chosen.
 */

export interface Variant {
  id: string;
  description: string;
  /** Offer headline with {run} placeholder (offer-copy experiment). */
  headline?: string;
  /** The same headline in Spanish. */
  headlineEs?: string;
  /** Price in the offer currency (price experiment). */
  price?: number;
  /** Playbook id (followups experiment). */
  playbook?: string;
  /** Product id (product experiment). */
  product?: string;
}

export interface Experiment {
  id: string;
  description: string;
  mode: 'ab' | 'bandit' | 'rule';
  goal: 'conversion' | 'revenue';
  variants: Variant[];
}

export const EXPERIMENTS: Experiment[] = [
  {
    id: 'offer-copy',
    description: 'Headline of the offer message',
    mode: 'ab',
    goal: 'conversion',
    variants: [
      { id: 'streak', description: 'Lead with the winning run', headline: '🔥 <b>{run} WINS IN A ROW</b>. Your turn.', headlineEs: '🔥 <b>{run} VICTORIAS SEGUIDAS</b>. Te toca.' },
      { id: 'best-pick', description: 'Lead with the best pick', headline: '🎯 <b>TODAY’S BEST PICK</b> is ready.', headlineEs: '🎯 <b>EL MEJOR PICK DE HOY</b> está listo.' },
      { id: 'money', description: 'Lead with the payout', headline: '💰 <b>RIDE THE STREAK</b>. Next one is the big one.', headlineEs: '💰 <b>SIGUE LA RACHA</b>. El siguiente es el grande.' },
    ],
  },
  {
    id: 'product',
    description: 'Which product to offer (after the first purchase, which is always STAKE 10)',
    mode: 'bandit',
    goal: 'revenue',
    variants: [
      { id: 'stake10', description: 'STAKE 10 · single pick', product: 'stake10', price: 9.99 },
      { id: 'superodds', description: 'SAFE SUPERODDS · combo 2.50–4.50', product: 'superodds', price: 24.99 },
      { id: 'megacuota', description: 'MEGACUOTA · combo 6.00–15.00', product: 'megacuota', price: 39.99 },
    ],
  },
  {
    id: 'price',
    description: 'Price paid (set by the user’s history and the pick odds, see pricing.ts)',
    mode: 'rule',
    goal: 'revenue',
    variants: [...new Set(Object.values(PRICING).flatMap((p) => p.prices))]
      .sort((a, b) => a - b)
      .map((p) => ({ id: `p${p}`, description: `€${p.toFixed(2)}`, price: p })),
  },
  {
    id: 'followups',
    description: 'Push sequence after the offer',
    mode: 'bandit',
    goal: 'conversion',
    variants: PLAYBOOKS.map((pb) => ({ id: pb.id, description: pb.description, playbook: pb.id })),
  },
];

export function getExperiment(id: string, list = EXPERIMENTS): Experiment | undefined {
  return list.find((e) => e.id === id);
}
