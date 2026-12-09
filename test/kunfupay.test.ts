import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { openDb } from '../src/db/index.js';
import { Repo } from '../src/db/repo.js';
import { KunfupayPayments } from '../src/payments/index.js';
import { KunfupayClient, verifyWebhookSignature } from '../src/payments/kunfupay.js';

function fakeFetch(statusOf: () => string) {
  const calls: Array<{ method: string; url: string; body?: any; headers: any }> = [];
  globalThis.fetch = (async (url: URL, init: RequestInit) => {
    calls.push({ method: init.method!, url: String(url), body: init.body ? JSON.parse(String(init.body)) : undefined, headers: init.headers });
    const body = init.method === 'POST'
      ? { id: 'sess_1', checkoutUrl: 'https://store.kunfupay.com/simple-x/1', status: 'pending', amount: 14.99, currency: 'EUR' }
      : { id: 'sess_1', status: statusOf(), amount: 14.99, currency: 'EUR' };
    return new Response(JSON.stringify(body), { status: init.method === 'POST' ? 201 : 200 });
  }) as typeof fetch;
  return calls;
}

function setup() {
  const repo = new Repo(openDb(':memory:'));
  const sub = repo.upsertSubscriber('1', 'u');
  const offer = repo.createOffer({ product_id: 'stake10', price: 14.99, currency: 'EUR', cap: 100, deadline: new Date(Date.now() + 3600_000).toISOString(), reason: 'streak' });
  const kp = new KunfupayPayments(new KunfupayClient('kfp_test.key'), repo, { productDescription: () => 'Metrika STAKE 10' });
  const paid: string[] = [];
  kp.setOnPaid(async (s, o, ref) => void paid.push(`${s}:${o}:${ref}`));
  return { repo, sub, offer, kp, paid };
}

test('kunfupay: one checkout session per user and offer', async () => {
  let status = 'pending';
  const calls = fakeFetch(() => status);
  const { sub, offer, kp, paid } = setup();
  const b1 = await kp.checkoutButton(offer, sub, 'Get STAKE 10 – €14.99', 14.99);
  const b2 = await kp.checkoutButton(offer, sub, 'Get STAKE 10 – €14.99', 14.99);
  assert.equal(b1.url, 'https://store.kunfupay.com/simple-x/1');
  assert.equal(b2.url, b1.url);
  const posts = calls.filter((c) => c.method === 'POST');
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0]!.body.amount, 14.99);
  assert.equal(posts[0]!.headers['X-API-Key'], 'kfp_test.key');
  assert.equal(posts[0]!.headers['Idempotency-Key'], `metrika-offer${offer.id}-sub${sub.id}`);

  assert.equal(await kp.checkNow(offer.id, sub.id), 'pending');
  status = 'completed';
  assert.equal(await kp.checkNow(offer.id, sub.id), 'paid');
  assert.equal(await kp.pollPending(), 0, 'already completed');
  assert.deepEqual(paid, [`${sub.id}:${offer.id}:sess_1`]);
});

test('kunfupay: signed webhook confirms once, duplicates ignored', async () => {
  fakeFetch(() => 'pending');
  const { sub, offer, kp, paid } = setup();
  await kp.checkoutButton(offer, sub, 'x', 14.99);
  const event = { eventId: 'evt_1', eventType: 'payment.completed', payload: { checkoutSessionId: 'sess_1', status: 'completed' }, timestamp: Date.now() };
  const raw = Buffer.from(JSON.stringify(event));
  const sig = 'sha256=' + createHmac('sha256', 'whsec').update(raw).digest('hex');
  assert.ok(verifyWebhookSignature(raw, sig, 'whsec'));
  assert.ok(!verifyWebhookSignature(raw, sig, 'other'));
  assert.ok(!verifyWebhookSignature(raw, undefined, 'whsec'));
  assert.equal(await kp.handleWebhook(event, raw.toString()), true);
  assert.equal(await kp.handleWebhook(event, raw.toString()), false);
  assert.equal(paid.length, 1);
});

test('kunfupay subscriptions: session per member and plan, webhooks and polling become events, cancel calls the API', async () => {
  const repo = new Repo(openDb(':memory:'));
  const sub = repo.upsertSubscriber('1', 'u');
  const offer = repo.createOffer({ product_id: 'premium-month', price: 29.99, currency: 'EUR', cap: 1e6, deadline: new Date(Date.now() + 3600_000).toISOString(), reason: 'subscription' });
  const kp = new KunfupayPayments(new KunfupayClient('kfp_test.key'), repo, {
    productDescription: () => 'x',
    subscription: { productId: 'prod_1', planIds: { 'premium-month': 'plan_m' } },
  });
  const events: string[] = [];
  kp.setOnSubscriptionEvent(async (e) => void events.push(`${e.type}:${e.sessionId}:${e.paymentId ?? ''}:${e.source}`));
  const periodEnd = Date.now() + 30 * 86_400_000;
  const calls: Array<{ method: string; path: string; body?: any }> = [];
  globalThis.fetch = (async (url: URL, init: RequestInit) => {
    const path = new URL(String(url)).pathname;
    calls.push({ method: init.method!, path, body: init.body ? JSON.parse(String(init.body)) : undefined });
    if (path.endsWith('/subscriptions/create')) return new Response(JSON.stringify({ id: 'ss_1', checkoutUrl: 'https://store.kunfupay.com/subscribe/ss_1', status: 'pending' }), { status: 201 });
    if (path.endsWith('/payments')) return new Response(JSON.stringify({ payments: [{ id: 'pay_1', amount: 29.99, currency: 'EUR', status: 'succeeded', createdAt: 1 }] }));
    if (path.endsWith('/cancel')) return new Response(JSON.stringify({ status: 'canceled' }));
    return new Response(JSON.stringify({ id: 'ss_1', status: 'active', currentPeriodEnd: periodEnd }));
  }) as typeof fetch;

  const plan = { id: 'premium-month' as const, label: 'Monthly', days: 30, price: 29.99, currency: 'EUR' as const, recurring: true };
  const button = await kp.subscribeButton(offer, sub, plan, 'Monthly');
  assert.equal(button.url, 'https://store.kunfupay.com/subscribe/ss_1');
  assert.deepEqual(calls[0]!.body.paymentPlanId, 'plan_m');
  assert.equal(calls[0]!.body.customerId, String(sub.id));
  assert.equal((await kp.subscribeButton(offer, sub, plan, 'Monthly')).url, button.url, 'the open checkout is reused');
  assert.equal(calls.length, 1);

  // Polling: the checkout was paid → the payment appears as payment_succeeded.
  assert.equal(await kp.pollRecurring(), 1);
  assert.deepEqual(events, ['payment_succeeded:ss_1:pay_1:poll']);

  // Webhooks map to the same events, once per eventId.
  const ev = { eventId: 'swe_1', eventType: 'subscription.suspended', payload: { subscriptionSessionId: 'ss_1', status: 'suspended' }, timestamp: 1 };
  assert.equal(await kp.handleWebhook(ev as any, '{}'), true);
  assert.equal(await kp.handleWebhook(ev as any, '{}'), false);
  const refundPending = { eventId: 'swe_2', eventType: 'refund.subscription.completed', payload: { subscriptionSessionId: 'ss_1', refund: { status: 'processing' } }, timestamp: 1 };
  await kp.handleWebhook(refundPending as any, '{}');
  assert.deepEqual(events.slice(1), ['suspended:ss_1::webhook'], 'only a completed refund counts');

  await kp.cancelRecurring(repo.getRecurringBySession('ss_1')!);
  assert.ok(calls.some((c) => c.method === 'POST' && c.path === '/api/v1/external/subscriptions/ss_1/cancel'));
});

test('kunfupay: each checkout sends the running bot as the return address', async () => {
  const calls = fakeFetch(() => 'pending');
  const { repo, sub, offer } = setup();
  let bot = 'Apuestas_Test_Bot';
  const kp = new KunfupayPayments(new KunfupayClient('kfp_test.key'), repo, { productDescription: () => 'x', successUrl: () => `https://t.me/${bot}` });
  await kp.checkoutButton(offer, sub, 'Get it', 14.99);
  assert.equal(calls.find((c) => c.method === 'POST')!.body.successUrl, 'https://t.me/Apuestas_Test_Bot');
  bot = 'Other_Bot'; // after a token change, no setting to update
  const other = repo.upsertSubscriber('999', null);
  await kp.checkoutButton(offer, other, 'Get it', 14.99);
  assert.equal(calls.filter((c) => c.method === 'POST').at(-1)!.body.successUrl, 'https://t.me/Other_Bot');
});

test('kunfupay: the payment check takes turns, so no checkout is left unchecked', async () => {
  const { repo, offer, kp } = setup();
  for (let i = 1; i <= 50; i++) {
    const s = repo.upsertSubscriber(String(100 + i), null);
    repo.insertCheckout({ provider: 'kunfupay', sessionId: `s${i}`, offerId: offer.id, subscriberId: s.id, url: 'https://x' });
  }
  const calls = fakeFetch(() => 'pending');
  const asked = () => calls.map((c) => c.url.split('/').pop());
  await kp.pollPending();
  assert.equal(calls.length, 20, 'at most 20 a round');
  await kp.pollPending();
  await kp.pollPending();
  assert.equal(new Set(asked()).size, 50, 'three rounds reach all 50');
  assert.deepEqual(asked().slice(50), Array.from({ length: 10 }, (_, i) => `s${i + 1}`), 'then it starts again from the first');
  // Two rounds started together: only one runs.
  calls.length = 0;
  await Promise.all([kp.pollPending(), kp.pollPending()]);
  assert.equal(calls.length, 20);
});
