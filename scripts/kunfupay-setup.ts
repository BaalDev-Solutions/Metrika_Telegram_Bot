/**
 * One-time setup for recurring Premium on Kunfupay: creates the subscription product with the
 * Weekly and Monthly plans (prices from src/core/plans.ts) and prints the ids for .env.
 *
 *   pnpm kunfupay:setup            → creates it (idempotent: running it again returns the same product)
 *
 * Needs KUNFUPAY_API_KEY in .env. Creating the product charges nobody; it starts hidden.
 */
import { config } from '../src/config.js';
import { KunfupayClient } from '../src/payments/kunfupay.js';
import { PLANS } from '../src/core/plans.js';

if (!config.kunfupayApiKey) {
  console.error('Set KUNFUPAY_API_KEY in .env first.');
  process.exit(1);
}
const client = new KunfupayClient(config.kunfupayApiKey, config.kunfupayApiUrl);
const recurring = PLANS.filter((p) => p.recurring);
const unit = (days: number) => (days === 7 ? 'week' : 'month') as 'week' | 'month';

// The EUR store the product is sold from ("Metrika Bot"); KUNFUPAY_SUB_STORE_ID overrides it.
const storeId = process.env.KUNFUPAY_SUB_STORE_ID || '6abd584c8ed52f548ac326e5';
const product = await client.createSubscriptionProduct({
  name: 'METRIKA TIPS Premium',
  currency: 'EUR',
  storeId,
  plans: recurring.map((p) => ({ name: p.label, amount: Math.round(p.price * 100), billingInterval: { unit: unit(p.days), count: 1 } })),
  idempotencyKey: `metrika-premium-v1-${storeId}`,
});
const idOf = (label: string) => product.paymentPlans.find((p) => p.name === label)?.id ?? '';
console.log(`Created "${product.name}" (${product.currency}) in store ${product.storeId ?? storeId}. Add these lines to .env:\n`);
console.log(`KUNFUPAY_SUB_PRODUCT_ID=${product.id}`);
console.log(`KUNFUPAY_SUB_WEEKLY_PLAN_ID=${idOf('Weekly')}`);
console.log(`KUNFUPAY_SUB_MONTHLY_PLAN_ID=${idOf('Monthly')}`);
