import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Publisher, type Sender } from '../src/core/publisher.js';
import { Sales } from '../src/core/sales.js';
import { PRODUCTS } from '../src/core/products.js';
import { PLAYBOOKS } from '../src/core/playbooks.js';
import { chooseArm } from '../src/core/policy.js';
import type { Experiment } from '../src/core/experiments.js';

const TEST_EXPERIMENTS: Experiment[] = [
  { id: 'followups', description: 'f', mode: 'bandit', goal: 'conversion', variants: [{ id: PLAYBOOKS[0]!.id, description: '', playbook: PLAYBOOKS[0]!.id }] },
  { id: 'price', description: 'p', mode: 'ab', goal: 'revenue', variants: [{ id: 'p9.99', description: '', price: 9.99 }] },
  { id: 'offer-copy', description: 'c', mode: 'ab', goal: 'conversion', variants: [{ id: 'best-pick', description: '', headline: 'BEST {run}' }] },
];
import { openDb } from '../src/db/index.js';
import { Repo } from '../src/db/repo.js';
import { MockEngine } from '../src/engine/mockEngine.js';
import { SimulatedPayments } from '../src/payments/index.js';
import type { Pick } from '../src/engine/types.js';

const future = new Date(Date.now() + 3 * 3600_000).toISOString();
let n = 0;
const mk = (odds: number, confidence: number): Pick => ({
  id: `p${++n}`, sport: 'football', league: 'L', market: 'Goals', selection: 'Under 3.5', homeTeam: 'A', awayTeam: 'B',
  kickoffAt: future, odds, confidence, stakePct: 1, analysis: '', status: 'open',
  operator: { id: 'op', name: 'Op', affiliateUrl: 'https://op.example' },
});

function setup() {
  const repo = new Repo(openDb(':memory:'));
  const engine = new MockEngine();
  const log: string[] = [];
  let id = 0;
  const sent: Record<string, Pick> = {};
  const sender: Sender = {
    sendPick: async (_s, pick, product) => { log.push(`pick ${product?.id ?? 'free'}`); sent[product?.id ?? 'free'] = pick; return ++id; },
    sendResult: async (_s, _r, _p, status, _st, product) => (log.push(`result ${product?.id ?? 'free'} ${status}`), ++id),
    sendSummary: async () => (log.push('summary'), ++id),
    sendOffer: async (_s, offer, _p, ctx) => (log.push(`offer ${offer.reason} taken=${ctx.taken} price=${ctx.price} head=${ctx.headline}`), ++id),
    sendImage: async () => 0,
    sendText: async () => (log.push('text'), ++id),
  };
  const publisher = new Publisher(repo, engine, sender, { minOdds: 1.4, picksPerBatch: 1, minLeadMinutes: 30, summaryMinRun: 4, summaryWindow: 18 });
  publisher.productOf = (pid) => PRODUCTS[pid as keyof typeof PRODUCTS];
  const pool = () => Promise.resolve([mk(1.8, 75), mk(1.9, 74), mk(1.3, 90), mk(2.0, 50)]);
  const sales = new Sales(repo, publisher, sender, new SimulatedPayments(), pool, { triggerRun: 4, offerCap: 100, offerMinutes: 120, warmupDelayMs: 0, timeUnitMs: 60_000, experiments: TEST_EXPERIMENTS });
  publisher.setListener(sales);
  const sub = repo.upsertSubscriber('1', 'u');
  repo.setLanguage(sub.id, 'en');
  return { repo, engine, publisher, sales, sub, log, sent };
}

test('sales: 4th free win in a row sends the STAKE 10 offer', async () => {
  const { engine, publisher, repo, sub, log } = setup();
  for (let i = 0; i < 4; i++) {
    engine.generateBatch(10);
    const [pick] = (await publisher.publishLatest()).selected;
    await publisher.resolve({ pickId: pick!.id, status: 'won' });
    await new Promise((r) => setTimeout(r, 10)); // warm-up runs in the background
    assert.equal(log.includes('offer streak taken=0 price=9.99 head=BEST 4'), i === 3, `offer only after win ${i + 1}`);
  }
  // Warm-up: streak, get ready + scarcity (no approved testimonials yet), then the offer.
  const tail = log.slice(log.indexOf('summary') + 1);
  assert.deepEqual(tail, ['text', 'text', 'offer streak taken=0 price=9.99 head=BEST 4']);
  assert.equal(repo.getSubscriberById(sub.id)!.state, 'offered');
});

test('sales: buy → STAKE 10 pick; loss → free recovery; win → next offer', async () => {
  const { publisher, sales, repo, sub, log, sent } = setup();
  await sales.makeOffer(sub, 'streak', 4);
  const offer = repo.activeOffer('stake10', 'streak')!;
  assert.equal(await sales.confirmPurchase(sub, offer.id, 'ref'), 'Payment confirmed ✅');
  assert.equal(await sales.confirmPurchase(sub, offer.id, 'ref'), 'You already bought this one.');
  assert.ok(sent.stake10!.odds >= 1.6 && sent.stake10!.odds <= 2.1, 'STAKE 10 odds range');
  assert.equal(repo.purchaseCount(offer.id), 1);

  await publisher.resolve({ pickId: sent.stake10!.id, status: 'lost' });
  assert.equal(repo.getSubscriberById(sub.id)!.state, 'recovery');
  assert.ok(log.includes('pick recovery'));
  assert.notEqual(sent.recovery!.id, sent.stake10!.id);

  await publisher.resolve({ pickId: sent.recovery!.id, status: 'won' });
  assert.ok(log.some((l) => l.startsWith('offer after_win taken=0 price=9.99')), log.join(' | '));
  assert.equal(log.at(-2), 'text', 'asks for a testimonial before the next offer');
  assert.equal(repo.getSubscriberById(sub.id)!.state, 'offered');
});

test('sales: closed offer cannot be bought', async () => {
  const { sales, repo, sub } = setup();
  const offer = repo.createOffer({ product_id: 'stake10', price: 14.99, currency: 'EUR', cap: 100, deadline: new Date(Date.now() - 1000).toISOString(), reason: 'streak' });
  assert.equal(await sales.confirmPurchase(sub, offer.id, null), 'This offer has closed.');
});

test('sales: follow-ups after the offer, stopped by a purchase', async () => {
  const { sales, repo, sub, log } = setup();
  await sales.makeOffer(sub, 'streak', 4);
  const offer = repo.activeOffer('stake10', 'streak')!;
  const at = (min: number) => new Date(Date.now() + min * 60_000);

  assert.equal(await sales.processFollowups(at(5)), 0);
  assert.equal(await sales.processFollowups(at(11)), 1, 'interest after 10 min');
  assert.equal(await sales.processFollowups(at(31)), 0, 'record skipped: no results yet');
  assert.equal(await sales.processFollowups(at(91)), 1, 'expiring 30 min before the 120 min deadline');
  assert.equal(log.filter((l) => l === 'text').length, 2);

  // A second user buys: their pending follow-ups are cancelled.
  const other = repo.upsertSubscriber('2', 'v');
  repo.setLanguage(other.id, 'en');
  await sales.makeOffer(other, 'streak', 4);
  await sales.confirmPurchase(repo.getSubscriberById(other.id)!, offer.id, 'ref');
  assert.equal(await sales.processFollowups(at(200)), 0);
});

test('sales: "No" to interest stops the pushes', async () => {
  const { sales, repo, sub } = setup();
  await sales.makeOffer(sub, 'streak', 4);
  const offer = repo.activeOffer('stake10', 'streak')!;
  await sales.answerInterest(sub, offer.id, false);
  assert.equal(repo.getSubscriberById(sub.id)!.state, 'slowed');
  assert.equal(await sales.processFollowups(new Date(Date.now() + 200 * 60_000)), 0);
});

test('learning: decisions record their outcome', async () => {
  const { sales, repo, sub } = setup();
  await sales.makeOffer(sub, 'streak', 4);
  const offer = repo.activeOffer('stake10', 'streak')!;
  assert.equal(repo.getDecision(sub.id, offer.id, 'followups')?.arm, PLAYBOOKS[0]!.id);
  await sales.confirmPurchase(sub, offer.id, 'ref');
  assert.equal(repo.getDecision(sub.id, offer.id, 'followups')?.outcome, 'bought');

  const other = repo.upsertSubscriber('2', 'v');
  repo.setLanguage(other.id, 'en');
  await sales.makeOffer(repo.getSubscriberById(other.id)!, 'streak', 4);
  await sales.processFollowups(new Date(Date.now() + 200 * 60_000)); // offer closed
  assert.equal(repo.getDecision(other.id, offer.id, 'followups')?.outcome, 'expired');
  const report = sales.learningReport()[0]!.variants[0]!;
  assert.equal(report.bought, 1);
  assert.equal(report.failed, 1);
  // Price test: the purchase was charged at the tested price.
  assert.equal(repo.getDecision(sub.id, offer.id, 'price')?.arm, 'p9.99');
  assert.equal(sales.priceFor(sub, offer), 9.99);
});

test('policy: the playbook that sells more is chosen more often', () => {
  const stats = [
    { arm: 'weak', successes: 2, failures: 48 },
    { arm: 'strong', successes: 20, failures: 30 },
    { arm: 'new', successes: 0, failures: 0 },
  ];
  const picks: Record<string, number> = { weak: 0, strong: 0, new: 0 };
  for (let i = 0; i < 2000; i++) picks[chooseArm(stats)]!++;
  assert.ok(picks.strong! > picks.weak! * 5, JSON.stringify(picks));
  assert.ok(picks.new! > 0, 'untried playbooks still get explored');
});

test('policy: revenue goal weighs conversion by price', () => {
  // Same conversion (50%), so the higher price brings more money and should win.
  const stats = [
    { arm: 'cheap', successes: 50, failures: 50 },
    { arm: 'dear', successes: 50, failures: 50 },
  ];
  const picks: Record<string, number> = { cheap: 0, dear: 0 };
  for (let i = 0; i < 500; i++) picks[chooseArm(stats, Math.random, { cheap: 9.99, dear: 19.99 })]!++;
  assert.ok(picks.dear! > 450, JSON.stringify(picks));
});

test('sales: "Yes" sends one short text with the buy button, never the offer again', async () => {
  const { sales, repo, sub, log } = setup();
  await sales.makeOffer(sub, 'streak', 4);
  const offer = repo.activeOffer('stake10', 'streak')!;
  const offersBefore = log.filter((l) => l.startsWith('offer')).length;
  await sales.answerInterest(sub, offer.id, true);
  assert.equal(log.filter((l) => l.startsWith('offer')).length, offersBefore);
  assert.equal(log.at(-1), 'text');
});

test('sales: pricing rule — first sale cheapest, reserved pick delivered on purchase', async () => {
  const { sales, repo, sub, log, sent } = setup();
  (sales as any).settings.experiments = TEST_EXPERIMENTS.map((e) => (e.id === 'price' ? { ...e, mode: 'rule' } : e));
  await sales.makeOffer(sub, 'streak', 8);
  const offer = repo.activeOffer('stake10', 'streak')!;
  assert.equal(sales.priceFor(sub, offer), 4.99, 'first purchase');
  const reserved = repo.getReservedPick(sub.id, offer.id)!;
  await sales.confirmPurchase(sub, offer.id, 'ref');
  assert.equal(sent.stake10!.id, reserved.id, 'the reserved pick is the one delivered');
  assert.ok(log.some((l) => l.includes('price=4.99')), log.join(' | '));
});

test('personal: a new user sees only their own record, no summary and no sale', async () => {
  const { engine, publisher, repo, sub, log } = setup();
  const results: string[] = [];
  const orig = (publisher as any).sender.sendResult;
  (publisher as any).sender.sendResult = async (s: any, r: any, p: any, status: any, st: any, prod: any) => {
    results.push(`${s.external_id} ${st.wins}/${st.total}`);
    return orig(s, r, p, status, st, prod);
  };
  // User 1 wins 3 in a row alone.
  for (let i = 0; i < 3; i++) {
    engine.generateBatch(10);
    const [pick] = (await publisher.publishLatest()).selected;
    await publisher.resolve({ pickId: pick!.id, status: 'won' });
  }
  // User 2 joins; both get the next pick, which wins.
  const newcomer = repo.upsertSubscriber('2', 'new');
  repo.setLanguage(newcomer.id, 'en');
  engine.generateBatch(10);
  const [pick] = (await publisher.publishLatest()).selected;
  await publisher.resolve({ pickId: pick!.id, status: 'won' });
  await new Promise((r) => setTimeout(r, 10));

  assert.ok(results.includes('1 4/4'), results.join(' | '));
  assert.ok(results.includes('2 1/1'), 'newcomer sees 1/1, not the global 4/4');
  assert.equal(publisher.userStats(newcomer.id).run, 1);
  assert.equal(repo.getSubscriberById(newcomer.id)!.state, 'free', 'no sale for the newcomer');
  assert.equal(repo.getSubscriberById(sub.id)!.state, 'offered', 'user 1 reached 4 wins: sale');
  assert.equal(log.filter((l) => l === 'summary').length, 1, 'only user 1 gets a summary');
});
