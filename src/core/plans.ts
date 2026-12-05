/**
 * Premium Experience subscription: every eligible pick of each batch (up to DAILY_PICK_CAP
 * a day) plus one STAKE 10 a day, included. Free users keep the top picks of each batch.
 */
export interface Plan {
  id: 'premium-day' | 'premium-week' | 'premium-month';
  label: string;
  days: number;
  price: number;
  currency: 'EUR';
}

export const PLANS: Plan[] = [
  { id: 'premium-day', label: '1 day', days: 1, price: 9.99, currency: 'EUR' },
  { id: 'premium-week', label: '7 days', days: 7, price: 19.99, currency: 'EUR' },
  { id: 'premium-month', label: '30 days', days: 30, price: 29.99, currency: 'EUR' },
];

export const PREMIUM = {
  name: 'PREMIUM EXPERIENCE',
  /** Most picks a subscriber receives per day (UTC). */
  dailyPickCap: 10,
  tagline: '5–10 picks daily + 1 STAKE 10 daily',
};

export function getPlan(id: string): Plan | undefined {
  return PLANS.find((p) => p.id === id);
}

/** Price per day, to compare plans. */
export function perDay(plan: Plan): number {
  return Math.round((plan.price / plan.days) * 100) / 100;
}
