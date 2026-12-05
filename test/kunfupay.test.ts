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
