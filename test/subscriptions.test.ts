import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Publisher, type Sender } from '../src/core/publisher.js';
import { Sales } from '../src/core/sales.js';
import { SubscriptionManager } from '../src/core/subscriptions.js';
import { PRODUCTS } from '../src/core/products.js';
import { openDb } from '../src/db/index.js';
import { Repo } from '../src/db/repo.js';
import { MockEngine } from '../src/engine/mockEngine.js';
import { SimulatedPayments } from '../src/payments/index.js';
import { plansPost } from '../src/telegram/templates.js';

const DAY = 86_400_000;

function setup() {
  const repo = new Repo(openDb(':memory:'));
  const texts: string[] = [];
  const views: any[] = [];
  let id = 0;
  const sender: Sender = {
    sendPick: async () => ++id,
    sendResult: async () => ++id,
    sendSummary: async () => ++id,
    sendOffer: async () => ++id,
    sendImage: async () => ++id,
    sendShareable: async () => ++id,
    sendPlans: async (_s, view) => (views.push(view), ++id),
    sendText: async (_s, html) => (texts.push(html), ++id),
  };
  const publisher = new Publisher(repo, new MockEngine(), sender, { minOdds: 1.4, picksPerBatch: 1, minLeadMinutes: 30, summaryMinRun: 4, summaryWindow: 18 });
  publisher.productOf = (pid) => PRODUCTS[pid as keyof typeof PRODUCTS];
  const payments = new SimulatedPayments(repo);
  const sales = new Sales(repo, publisher, sender, payments, async () => [], { triggerRun: 4, offerCap: 100, offerMinutes: 120, warmupDelayMs: 0, timeUnitMs: 60_000 });
  const alerts: string[] = [];
  const subs = new SubscriptionManager(repo, sales, payments, async (h) => void alerts.push(h));
  payments.setOnSubscriptionEvent((ev) => subs.handle(ev));
  const sub = repo.upsertSubscriber('1', 'ana');
  repo.setLanguage(sub.id, 'en');
  /** Opens /subscription and taps the plan's button (simulated subscribe). */
  const subscribe = async (planId: string) => {
    await sales.showPlans(repo.getSubscriberById(sub.id)!);
    const view = views.at(-1);
    const button = view.plans.find((p: any) => p.plan.id === planId).checkout;
    return subs.simulateSubscribe(Number(button.data.split(':')[1]));
  };
  const me = () => repo.getSubscriberById(sub.id)!;
  const revenue = () => repo.userPurchases(sub.id).length;
  return { repo, sales, subs, payments, sub, texts, views, alerts, subscribe, me, revenue };
}

test('subscriptions: plans offer Weekly and Monthly as recurring, the day pass as one-time', async () => {
  const { views, sales, me } = setup();
  await sales.showPlans(me());
  const v = views.at(-1);
  assert.deepEqual(v.plans.map((p: any) => [p.plan.id, p.checkout.data.split(':')[0]]), [
    ['premium-week', 'subpay'],
    ['premium-month', 'subpay'],
    ['premium-day', 'buy'],
  ]);
  const { text } = plansPost(v);
  assert.ok(text.includes('<b>Weekly</b> · <b>€19.99</b>/week'));
  assert.ok(text.includes('renew automatically'));
});

test('subscriptions: subscribe → Premium until the period end, one payment counted, status shows the renewal', async () => {
  const { repo, sales, subscribe, me, texts, views, revenue } = setup();
  assert.equal(await subscribe('premium-month'), 'Subscribed ✅');
  const access = repo.activeSubscription(me().id)!;
  assert.ok(Math.abs(Date.parse(access.ends_at) - Date.now() - 30 * DAY) < 60_000);
  assert.equal(revenue(), 1, 'activated + initial payment_succeeded = one payment');
  assert.equal(repo.userPurchases(me().id)[0]!.amount, 29.99);
  assert.ok(texts.at(-1)!.includes('Renews automatically'));
  assert.equal(repo.renewingRecurring(me().id)!.status, 'active');

  await sales.showPlans(me());
  const v = views.at(-1);
  assert.equal(v.plans.length, 0, 'checking the status creates no checkout');
  assert.equal(v.renewing.plan.id, 'premium-month');
  const { text, keyboard } = plansPost(v);
  assert.ok(text.includes('renews automatically'));
  assert.ok(JSON.stringify(keyboard).includes('subcancel:ask'));
  assert.equal(await subscribe('premium-week').catch(() => 'no buttons'), 'no buttons', 'no second subscription while renewing');
});

test('subscriptions: renewal extends access; repeated or out-of-order events change nothing', async () => {
  const { repo, subs, subscribe, me, texts, revenue } = setup();
  await subscribe('premium-week');
  const end1 = Date.parse(repo.activeSubscription(me().id)!.ends_at);
  assert.equal(await subs.simulate(me(), 'renew'), 'Simulated: payment_succeeded');
  const end2 = Date.parse(repo.activeSubscription(me().id)!.ends_at);
  assert.ok(Math.abs(end2 - end1 - 7 * DAY) < 60_000);
  assert.equal(revenue(), 2);
  assert.ok(texts.at(-1)!.includes('PREMIUM RENEWED'));

  const r = repo.latestRecurring(me().id)!;
  await subs.handle({ type: 'payment_succeeded', sessionId: r.session_id, paymentId: 'sim-pay-1-2', periodEnd: end2, source: 'webhook' });
  await subs.handle({ type: 'activated', sessionId: r.session_id, source: 'webhook' });
  assert.equal(revenue(), 2, 'duplicate payment ids and a late activation are ignored');
  assert.equal(Date.parse(repo.activeSubscription(me().id)!.ends_at), end2);
});

test('subscriptions: failed payment warns; suspension ends Premium now', async () => {
  const { repo, subs, subscribe, me, texts } = setup();
  await subscribe('premium-week');
  await subs.simulate(me(), 'fail');
  assert.equal(repo.latestRecurring(me().id)!.status, 'past_due');
  assert.ok(texts.at(-1)!.includes('renewal payment failed'));
  assert.ok(repo.activeSubscription(me().id), 'still Premium while the provider retries');
  await subs.simulate(me(), 'suspend');
  assert.equal(repo.activeSubscription(me().id), undefined);
  assert.equal(repo.latestRecurring(me().id)!.status, 'suspended');
  assert.ok(texts.at(-1)!.includes('PREMIUM STOPPED'));
});

test('subscriptions: cancel renewal keeps the paid period, then Premium ends without a charge', async () => {
  const { repo, sales, subs, subscribe, me, views } = setup();
  await subscribe('premium-week');
  const end = Date.parse(repo.activeSubscription(me().id)!.ends_at);
  assert.equal(await subs.cancelRenewal(me(), 'user'), 'ok');
  assert.equal(repo.renewingRecurring(me().id), undefined);
  assert.ok(repo.activeSubscription(me().id), 'kept until the end of the paid week');
  // A late "canceled" webhook for our own cancellation sends nothing new.
  await subs.handle({ type: 'canceled', sessionId: repo.latestRecurring(me().id)!.session_id, source: 'webhook' });
  assert.equal(repo.latestRecurring(me().id)!.cancel_reason, 'user');
  // At the end: no grace (not renewing) → the plans again.
  await sales.processJobs(new Date(end + 1000));
  assert.equal(repo.activeSubscription(me().id, new Date(end + 1000)), undefined);
  assert.equal(views.at(-1).reason, 'ended');
});

test('subscriptions: renewal not paid at the period end → 48 h grace, then cancelled and stopped', async () => {
  const { repo, sales, subscribe, me, texts } = setup();
  await subscribe('premium-week');
  const end = Date.parse(repo.activeSubscription(me().id)!.ends_at);
  await sales.processJobs(new Date(end + 1000));
  const grace = repo.activeSubscription(me().id, new Date(end + 1000))!;
  assert.equal(grace.plan_id, 'premium-grace');
  assert.ok(Math.abs(Date.parse(grace.ends_at) - end - 48 * 3600_000) < 60_000);
  await sales.processJobs(new Date(Date.parse(grace.ends_at) + 1000));
  const r = repo.latestRecurring(me().id)!;
  assert.deepEqual([r.status, r.cancel_reason], ['canceled', 'unpaid']);
  assert.ok(texts.some((t) => t.includes('renewal payment did not go through')));
});

test('subscriptions: a renewal paid during the grace period continues Premium', async () => {
  const { repo, sales, subs, subscribe, me } = setup();
  await subscribe('premium-week');
  const end = Date.parse(repo.activeSubscription(me().id)!.ends_at);
  await sales.processJobs(new Date(end + 1000)); // grace starts
  const r = repo.latestRecurring(me().id)!;
  await subs.handle({ type: 'payment_succeeded', sessionId: r.session_id, paymentId: 'late-1', periodEnd: end + 7 * DAY, source: 'webhook' }, new Date(end + 3600_000));
  const access = repo.activeSubscription(me().id, new Date(end + 3 * DAY))!;
  assert.equal(access.plan_id, 'premium-week');
  assert.equal(repo.latestRecurring(me().id)!.status, 'active');
});

test('subscriptions: dispute stops Premium, the payment stops counting, owners are alerted', async () => {
  const { repo, subs, subscribe, me, alerts } = setup();
  await subscribe('premium-month');
  await subs.simulate(me(), 'dispute');
  assert.equal(repo.activeSubscription(me().id), undefined);
  assert.equal(repo.latestRecurring(me().id)!.cancel_reason, 'dispute');
  assert.ok(alerts[0]!.includes('Dispute opened'));
  assert.equal(repo.userPurchases(me().id).length, 0, 'the disputed payment no longer counts as a purchase');
  // A late renewal never brings access back after a dispute.
  await subs.simulate(me(), 'renew');
  assert.equal(repo.activeSubscription(me().id), undefined);
});

test('subscriptions: owner revoke ends Premium and stops the renewal; reminder the day before', async () => {
  const { repo, sales, subs, subscribe, me, texts } = setup();
  await subscribe('premium-week');
  const end = Date.parse(repo.activeSubscription(me().id)!.ends_at);
  await sales.processJobs(new Date(end - 23 * 3600_000));
  assert.ok(texts.some((t) => t.includes('Your Premium renews tomorrow')));
  assert.equal(await subs.revoke(me()), true);
  assert.equal(repo.activeSubscription(me().id), undefined);
  assert.equal(repo.renewingRecurring(me().id), undefined);
  assert.equal(repo.latestRecurring(me().id)!.cancel_reason, 'owner');
});

test('subscriptions: a checkout an owner cancelled but that gets paid → paid period only, renewal stopped, owners alerted', async () => {
  const { repo, sales, subs, me, views, alerts, payments } = setup();
  await sales.showPlans(me());
  const id = Number(views.at(-1).plans.find((p: any) => p.plan.id === 'premium-week').checkout.data.split(':')[1]);
  repo.updateRecurring(id, { status: 'canceled', renews: 0, cancel_reason: 'owner', canceled_at: new Date().toISOString() });
  const r = repo.getRecurring(id)!;
  await payments.emit({ type: 'payment_succeeded', sessionId: r.session_id, paymentId: 'late-pay', amount: 19.99, periodEnd: Date.now() + 7 * DAY, source: 'webhook' });
  assert.ok(repo.activeSubscription(me().id), 'they get the week they paid for');
  assert.equal(repo.renewingRecurring(me().id), undefined, 'but it never renews');
  assert.ok(alerts[0]!.includes('cancelled Premium link was paid'));
});
