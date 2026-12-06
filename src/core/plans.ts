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
  /**
   * true = a subscription charged automatically every period by the payment provider
   * (Kunfupay "Productos por suscripción"), until the member cancels the renewal.
   * false = a one-time pass for `days`.
   */
  recurring: boolean;
}

export const PLANS: Plan[] = [
  { id: 'premium-week', label: 'Weekly', days: 7, price: 19.99, currency: 'EUR', recurring: true },
  { id: 'premium-month', label: 'Monthly', days: 30, price: 29.99, currency: 'EUR', recurring: true },
  { id: 'premium-day', label: '1-day pass', days: 1, price: 9.99, currency: 'EUR', recurring: false },
];

/** Days of grace after a renewal date while the provider retries a failed payment. */
export const RENEWAL_GRACE_HOURS = 48;
/** Reminder before the renewal / the end of a plan. */
export const REMINDER_HOURS = 24;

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
