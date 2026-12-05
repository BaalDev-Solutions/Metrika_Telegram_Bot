import { PLAYBOOKS } from './playbooks.js';
import { STAKE10_PRICING } from './pricing.js';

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
  /** Price in the offer currency (price experiment). */
  price?: number;
  /** Playbook id (followups experiment). */
  playbook?: string;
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
      { id: 'streak', description: 'Lead with the winning run', headline: '🔥 <b>{run} WINS IN A ROW</b>. Your turn.' },
      { id: 'best-pick', description: 'Lead with the best pick', headline: '🎯 <b>TODAY’S BEST PICK</b> is ready.' },
      { id: 'money', description: 'Lead with the payout', headline: '💰 <b>RIDE THE STREAK</b>. Next one is the big one.' },
    ],
  },
  {
    id: 'price',
    description: 'STAKE 10 price (set by the user’s history and the pick odds, see pricing.ts)',
    mode: 'rule',
    goal: 'revenue',
    variants: STAKE10_PRICING.prices.map((p) => ({ id: `p${p}`, description: `€${p.toFixed(2)}`, price: p })),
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
