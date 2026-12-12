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
    sendShareable: async () => (log.push('shareable'), ++id),
    sendPlans: async (sub: any, view: any) => (log.push(`plans ${view.reason} active=${!!view.activeUntil}`), ++id),
    sendText: async () => (log.push('text'), ++id),
  };
  const publisher = new Publisher(repo, engine, sender, { minOdds: 1.4, picksPerBatch: 1, minLeadMinutes: 30, summaryMinRun: 4, summaryWindow: 18 });
  publisher.productOf = (pid) => PRODUCTS[pid as keyof typeof PRODUCTS];
  const pool = () => Promise.resolve([mk(1.8, 75), mk(1.9, 74), mk(1.3, 90), mk(2.0, 50)]);
  const sales = new Sales(repo, publisher, sender, new SimulatedPayments(repo), pool, { triggerRun: 4, offerCap: 100, offerMinutes: 120, warmupDelayMs: 0, timeUnitMs: 60_000, experiments: TEST_EXPERIMENTS });
  publisher.setListener(sales);
  const sub = repo.upsertSubscriber('1', 'u');
  repo.setLanguage(sub.id, 'en');
  return { repo, engine, publisher, sales, sub, log, sent };
}

test('sales: 4th free win in a row sends the STAKE 10 offer', async () => {
  const { engine, publisher, repo, sub, log, sales } = setup();
  for (let i = 0; i < 4; i++) {
    engine.generateBatch(10);
    const [pick] = (await publisher.publishLatest()).selected;
    await publisher.resolve({ pickId: pick!.id, status: 'won' });
    await sales.processJobs(new Date(Date.now() + 1000)); // warm-up steps are durable jobs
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
  // Loss → the guarantee is offered; "Yes" sends the free STAKE 10 (once).
  const lostPub = repo.getPublicationByPick(sent.stake10!.id)!;
  await sales.answerGuarantee(sub, lostPub.id, true);
  await sales.answerGuarantee(sub, lostPub.id, true);
  assert.equal(log.filter((l) => l === 'pick recovery').length, 1, 'guarantee claimed only once');
  assert.equal(repo.getSubscriberById(sub.id)!.state, 'recovery');
  assert.ok(log.includes('pick recovery'));
  assert.notEqual(sent.recovery!.id, sent.stake10!.id);

  await publisher.resolve({ pickId: sent.recovery!.id, status: 'won' });
  assert.ok(log.some((l) => l.startsWith('offer after_win taken=0 price=9.99')), log.join(' | '));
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

  assert.equal(await sales.processFollowups(at(14)), 0, 'nothing in the first minutes');
  assert.equal(await sales.processFollowups(at(16)), 1, 'interest after 15 min');
  assert.equal(await sales.processFollowups(at(41)), 0, 'record skipped: no results yet');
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
  const { engine, publisher, repo, sub, log, sales } = setup();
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
  await sales.processJobs(new Date(Date.now() + 1000));

  assert.ok(results.includes('1 4/4'), results.join(' | '));
  assert.ok(results.includes('2 1/1'), 'newcomer sees 1/1, not the global 4/4');
  assert.equal(publisher.userStats(newcomer.id).run, 1);
  assert.equal(repo.getSubscriberById(newcomer.id)!.state, 'free', 'no sale for the newcomer');
  assert.equal(repo.getSubscriberById(sub.id)!.state, 'offered', 'user 1 reached 4 wins: sale');
  assert.equal(log.filter((l) => l === 'summary').length, 1, 'only user 1 gets a summary');
});

test('combos: units per selection and combo, guarantee offered on loss', async () => {
  const { comboUnits } = await import('../src/core/units.js');
  const { makeCombo, PRODUCTS } = await import('../src/core/products.js');
  const legs = [mk(1.5, 70), mk(2.0, 60)];
  const won = comboUnits(legs.map((l) => ({ ...l, status: 'won' as const })), PRODUCTS.superodds);
  // Singles: stake 10 at odds 1.50, stake 8 at odds 2.00. Combo @3.00 in the 2.5–4.5 window: stake 4.
  assert.deepEqual(won.singles.map((x) => x.stake), [10, 8]);
  assert.deepEqual(won.singles.map((x) => x.units), [5, 8]);
  assert.equal(won.combo.stake, 4);
  assert.equal(won.combo.units, 8); // 4u × (3.00 − 1)
  assert.equal(won.total, 21);
  const { comboStakeFor, singleStakeFor } = await import('../src/core/units.js');
  assert.deepEqual([2.5, 3.5, 4.5, 9].map((o) => comboStakeFor(PRODUCTS.superodds, o)), [5, 4, 2, 2], 'bigger combo odds, lower stake, never under 2');
  assert.deepEqual([1.3, 1.5, 1.65, 1.8, 2.2].map((o) => singleStakeFor(PRODUCTS.superodds, o)), [10, 10, 9, 9, 8]);
  const lost = comboUnits([{ ...legs[0]!, status: 'lost' as const }, { ...legs[1]!, status: 'won' as const }], PRODUCTS.superodds);
  assert.equal(lost.total, -10 + 8 - 4);
  assert.equal(makeCombo(legs).odds, 3);
});

test('combos: built from picks within the product odds window, one per match', async () => {
  const { comboCandidates, PRODUCTS } = await import('../src/core/products.js');
  const picks = [mk(1.5, 70), mk(1.6, 68), mk(1.7, 66), mk(1.8, 64), mk(2.0, 60)].map((p, i) => ({ ...p, homeTeam: `H${i}`, awayTeam: `A${i}` }));
  const safe = comboCandidates(PRODUCTS.superodds, [], picks)[0]!;
  assert.ok(safe.odds >= 2.5 && safe.odds <= 4.5, `safe ${safe.odds}`);
  const mega = comboCandidates(PRODUCTS.megacuota, [], picks)[0]!;
  assert.ok(mega.odds >= 6 && mega.odds <= 15, `mega ${mega.odds}`);
  assert.equal(new Set(mega.legs!.map((l) => l.homeTeam)).size, mega.legs!.length);
});

test('combos: legs settle the combo; buyers get a units breakdown', async () => {
  const { publisher, repo, sales, sub, log } = setup();
  const legs = [mk(1.5, 70), mk(1.9, 60)].map((p, i) => ({ ...p, homeTeam: `H${i}` }));
  const { makeCombo, PRODUCTS } = await import('../src/core/products.js');
  const combo = makeCombo(legs);
  const pubId = repo.insertPublication(combo, 'paid-superodds', 'superodds');
  repo.insertComboLegs(pubId, legs.map((l) => l.id));
  await publisher.deliver(sub, pubId, 'pick', async () => 999);
  assert.equal(await publisher.resolve({ pickId: legs[0]!.id, status: 'won' }), null, 'one leg: still open');
  const out = await publisher.resolve({ pickId: legs[1]!.id, status: 'lost' });
  assert.equal(out?.replies, 1);
  assert.equal(repo.getPublication(pubId)!.status, 'lost');
  assert.ok(log.includes('result superodds lost'));
  void sales; void PRODUCTS;
});

test('referrals: every 3 friends who join → 1 free STAKE 10', async () => {
  const { sales, repo, sub, log } = setup();
  for (let i = 0; i < 5; i++) {
    const f = repo.upsertSubscriber(`f${i}`, null);
    repo.setReferredBy(f.id, sub.id);
    repo.setLanguage(f.id, 'en');
    await sales.onReferralQualified(sub.id);
  }
  assert.equal(log.filter((l) => l === 'pick gift').length, 1);
  assert.equal(repo.referralGifts(sub.id), 1);
  assert.equal(repo.qualifiedReferrals(sub.id), 5);
  assert.ok(!repo.setReferredBy(sub.id, sub.id), 'cannot invite yourself');
});

test('reliability: a restart in the middle of a warm-up never leaves the user stuck', async () => {
  const { sales, repo, sub, log } = setup();
  sales.startWarmUp(sub, 4);
  assert.equal(repo.getSubscriberById(sub.id)!.state, 'warming');
  // "Restart": the jobs are in the database, so a new run picks them up and finishes the sale.
  assert.equal(sales.recoverStuck(), 0, 'jobs pending: nothing to recover');
  await sales.processJobs(new Date(Date.now() + 1000));
  assert.equal(repo.getSubscriberById(sub.id)!.state, 'offered');
  assert.ok(log.some((l) => l.startsWith('offer streak')));
  // A user left in 'warming' with no jobs (old bug) is put back to free.
  repo.setState(sub.id, 'warming');
  assert.equal(sales.recoverStuck(), 1);
  assert.equal(repo.getSubscriberById(sub.id)!.state, 'free');
});

test('reliability: a delivery with no pick available waits as a job and is sent later', async () => {
  const { sales, repo, sub, log, publisher } = setup();
  let available = false;
  // The only picks that fit already went out free: the guarantee may still use them (owner, 2026-12-12).
  const fits = [mk(1.8, 75), mk(1.9, 74)];
  for (const p of fits) repo.insertPublication(p, 'b1', 'free');
  (sales as any).candidates = async () => (available ? fits : []);
  // Lost paid pick → guarantee claimed, but no pick fits right now.
  const lost = repo.insertPublication(mk(1.8, 70), 'paid-stake10', 'stake10');
  repo.offerGuarantee(sub.id, lost);
  const owners: string[] = [];
  sales.notifyOwners = async (html) => void owners.push(html);
  await sales.answerGuarantee(sub, lost, true);
  assert.equal(log.filter((l) => l === 'pick recovery').length, 0);
  assert.equal(repo.pendingJobs(sub.id, 'deliver'), 1, 'the promise is stored');
  assert.equal(repo.guaranteeDetail()[0].state, 'waiting', 'the owners can see it waits');
  assert.equal(sales.recoverStuck(), 0, 'waiting for a delivery is not stuck');
  await sales.processJobs(new Date(Date.now() + 3600_000));
  assert.equal(repo.pendingJobs(sub.id, 'deliver'), 1, 'still waiting');
  available = true;
  await sales.processJobs(new Date(Date.now() + 2 * 3600_000));
  assert.equal(log.filter((l) => l === 'pick recovery').length, 1, 'delivered when a pick appears');
  assert.equal(repo.pendingJobs(sub.id, 'deliver'), 0);
  const g = repo.guaranteeDetail()[0];
  assert.equal(g.state, 'sent');
  assert.ok([1.8, 1.9].includes((g.pick as any).odds), 'which pick was sent');
  assert.equal(owners.length, 1, 'the owners are told once');
  assert.match(owners[0], /Guarantee sent/);
  void publisher;
});

test('profile: events, units, funnel and tags describe each account', async () => {
  const { buildProfile } = await import('../src/core/profile.js');
  const { engine, publisher, repo, sub, sales } = setup();
  repo.testMode = true;
  // 3 free wins (stake 1% each, as generated by mk? use engine picks) → sale, bought, paid pick lost → guarantee claimed.
  const odds: number[] = [];
  for (let i = 0; i < 4; i++) {
    engine.generateBatch(10);
    const [pick] = (await publisher.publishLatest()).selected;
    odds.push(pick!.odds * pick!.stakePct - pick!.stakePct);
    repo.logEvent(sub.id, 'pick.vote', { pickId: pick!.id, vote: i < 3 ? 'like' : 'dislike' });
    await publisher.resolve({ pickId: pick!.id, status: 'won' });
  }
  await sales.processJobs(new Date(Date.now() + 1000));
  const offer = repo.activeOffer('stake10', 'streak')!;
  await sales.confirmPurchase(sub, offer.id, 'ref');
  const paidPick = repo.getReservedPick(sub.id, offer.id)!;
  await publisher.resolve({ pickId: paidPick.id, status: 'lost' });
  await sales.answerGuarantee(sub, repo.getPublicationByPick(paidPick.id)!.id, true);
  repo.logEvent(sub.id, 'user.command', { command: 'stats' });
  repo.logEvent(sub.id, 'user.message', { text: 'is this worth it?' });

  const p = buildProfile(repo, repo.getSubscriberById(sub.id)!);
  assert.deepEqual([p.record.wins, p.record.losses, p.record.best], [4, 1, 4]);
  assert.equal(p.units.paid, -10, 'paid STAKE 10 lost = −10u');
  assert.ok(Math.abs(p.units.free - odds.reduce((a, b) => a + b, 0)) < 0.05, `free units ${p.units.free}`);
  assert.deepEqual([p.follows.in, p.follows.skip], [3, 1]);
  assert.deepEqual([p.funnel.offers, p.funnel.bought, p.funnel.conversion], [1, 1, 100]);
  assert.deepEqual([p.spent.purchases, p.spent.total, p.spent.byProduct.stake10], [1, 9.99, 1]);
  assert.deepEqual(p.guarantees, { offered: 1, claimed: 1 });
  assert.equal(p.activity.commands.stats, 1);
  assert.deepEqual(p.activity.lastMessages, ['is this worth it?']);
  assert.ok(p.tags.includes('first-time buyer'));

  const types = new Set(repo.userEvents(sub.id).map((e) => e.type));
  for (const t of ['sent.pick', 'sent.result', 'sent.offer', 'warmup.started', 'purchase', 'guarantee.offered', 'guarantee.claimed'])
    assert.ok(types.has(t), `event ${t} logged`);
  assert.ok(repo.userEvents(sub.id).every((e) => e.is_test === 1), 'test mode flags every event');
  const result = repo.userEvents(sub.id).find((e) => e.type === 'sent.result' && JSON.parse(e.data).product === 'stake10')!;
  assert.equal(JSON.parse(result.data).units, -10);
});

test('premium: plans, activation, extra picks with daily cap, daily STAKE 10, end notice', async () => {
  const { engine, publisher, repo, sales, sub, log } = setup(); // free picks per batch = 1 in this setup
  const free = repo.upsertSubscriber('2', 'freeuser');
  repo.setLanguage(free.id, 'en');
  const count = (who: string) => log.filter((l) => l === `pick free`).length; void count;

  // A batch: the top pick goes to everybody, the rest are Premium extras.
  const batch = engine.generateBatch(12);
  const eligible = batch.picks.filter((p) => p.odds >= 1.4).length;
  await publisher.publishLatest();
  assert.equal(repo.picksToday(sub.id), 1);
  assert.equal(repo.picksToday(free.id), 1);

  // Plans menu, then buy 7 days (simulated).
  await sales.showPlans(sub);
  assert.ok(log.includes('plans menu active=false'));
  const week = repo.activeOffer('premium-week', 'subscription')!;
  assert.equal(await sales.confirmPurchase(sub, week.id, 'ref'), 'Payment confirmed ✅');
  const active = repo.activeSubscription(sub.id)!;
  assert.equal(Math.round((Date.parse(active.ends_at) - Date.now()) / 86_400_000), 7);
  assert.ok(sales.isPremium(repo.getSubscriberById(sub.id)!));

  // On activation the subscriber gets the open Premium extras (up to 10 a day); the free user does not.
  assert.equal(repo.picksToday(sub.id), Math.min(eligible, 10));
  assert.equal(repo.picksToday(free.id), 1);

  // Daily STAKE 10: delivered once today, next one scheduled for tomorrow.
  await sales.processJobs(new Date(Date.now() + 1000));
  await sales.processJobs(new Date(Date.now() + 2000));
  assert.equal(log.filter((l) => l === 'pick daily10').length, 1);
  assert.ok(repo.deliveredToday(sub.id, 'daily10'));
  assert.equal(repo.pendingJobs(sub.id, 'daily10'), 1);

  // Extending: 30 more days start when the current plan ends.
  await sales.showPlans(repo.getSubscriberById(sub.id)!);
  assert.ok(log.includes('plans menu active=true'));
  await sales.confirmPurchase(sub, repo.activeOffer('premium-month', 'subscription')!.id, 'ref2');
  assert.equal(Math.round((Date.parse(repo.activeSubscription(sub.id)!.ends_at) - Date.now()) / 86_400_000), 37);

  // No pay-per-pick sales while Premium; a free win run does not start a warm-up.
  await sales.makeOffer(repo.getSubscriberById(sub.id)!, 'streak', 5);
  assert.ok(!log.some((l) => l.startsWith('offer streak')));

  // When the plan ends: notice with the plans, daily STAKE 10 stops.
  await sales.processJobs(new Date(Date.now() + 38 * 86_400_000));
  assert.ok(log.includes('plans ended active=false'));
  const p = (await import('../src/core/profile.js')).buildProfile(repo, repo.getSubscriberById(sub.id)!);
  assert.deepEqual([p.premium.plans, p.premium.days], [2, 37]);
});

test('admin: stats split real and test money; pause switches; grant Premium', async () => {
  const { AdminStats } = await import('../src/core/adminStats.js');
  const { openDb: open } = await import('../src/db/index.js');
  const { Repo: R } = await import('../src/db/repo.js');
  // Own database so the stats object can read it.
  const db = open(':memory:');
  const repo = new R(db);
  const stats = new AdminStats(db);
  const a = repo.upsertSubscriber('1', 'ana');
  const b = repo.upsertSubscriber('2', 'bob');
  repo.setLanguage(a.id, 'en');
  repo.setLanguage(b.id, 'en');
  repo.upsertSubscriber('3', null); // never chose a language
  const offer = repo.createOffer({ product_id: 'stake10', price: 4.99, currency: 'EUR', cap: 100, deadline: new Date(Date.now() + 3600_000).toISOString(), reason: 'streak' });
  repo.insertPurchase({ offerId: offer.id, subscriberId: a.id, provider: 'kunfupay', paymentRef: 'x', amount: 4.99, currency: 'EUR' });
  repo.insertPurchase({ offerId: offer.id, subscriberId: b.id, provider: 'simulated', paymentRef: 'y', amount: 9.99, currency: 'EUR' });
  repo.addSubscription({ subscriberId: a.id, planId: 'premium-week', days: 7, amount: 19.99, currency: 'EUR', provider: 'kunfupay' });
  repo.setBlocked(b.id);

  const o = stats.overview();
  assert.deepEqual([o.users.total, o.users.active, o.users.noLanguage, o.users.blocked], [3, 1, 1, 1]);
  assert.deepEqual(o.revenue.all, { real: 4.99, test: 9.99 });
  assert.deepEqual([o.payers.real, o.payers.test], [1, 1]);
  assert.deepEqual([o.premium.active, o.premium.expiring3d], [1, 0]);
  assert.equal(stats.premium().active[0]!.username, 'ana');
  assert.equal(stats.sales().byProduct[0]!.purchases, 2);
  const f = stats.funnel();
  assert.deepEqual([f.joined, f.choseLanguage, f.bought, f.premium], [3, 2, 2, 1]);
  assert.equal(stats.health().sendErrors24h, 0);

  // Switches.
  assert.equal(repo.flag('sales_paused'), false);
  repo.setMeta('sales_paused', '1');
  assert.equal(repo.flag('sales_paused'), true);
  repo.setUnblocked(b.id);
  assert.equal(repo.getSubscriberById(b.id)!.status, 'active');
});

test('admin: paused sales send no offers; paused picks send no picks; grant gives Premium for free', async () => {
  const { engine, publisher, repo, sales, sub, log } = setup();
  repo.setMeta('sales_paused', '1');
  await sales.makeOffer(sub, 'streak', 5);
  assert.ok(!log.some((l) => l.startsWith('offer')), 'no offer while paused');
  repo.setMeta('sales_paused', '0');

  repo.setMeta('publishing_paused', '1');
  engine.generateBatch(10);
  assert.equal((await publisher.publishLatest()).skipped, 'publishing is paused');
  repo.setMeta('publishing_paused', '0');
  assert.ok((await publisher.publishLatest()).selected.length > 0);

  await sales.grantPremium(sub, 3);
  const s = repo.activeSubscription(sub.id)!;
  assert.deepEqual([s.provider, s.amount, s.plan_id], ['admin', 0, 'premium-grant']);
  assert.equal(repo.purchasesBy(sub.id), 0, 'a grant is not a purchase');
});

test('learning: decisions of the owners\' own accounts are ignored by the sales tests', () => {
  const { repo, sub } = setup();
  const owner = repo.upsertSubscriber('999', 'owner');
  const offer = repo.createOffer({ product_id: 'stake10', price: 4.99, currency: 'EUR', cap: 100, deadline: new Date(Date.now() + 3600_000).toISOString(), reason: 'streak' });
  repo.insertDecision(sub.id, offer.id, 'product', 'stake10');
  repo.insertDecision(owner.id, offer.id, 'product', 'stake10');
  assert.equal(repo.armStats('product')[0]!.shown, 2);
  repo.learningExcluded = ['999'];
  assert.equal(repo.armStats('product')[0]!.shown, 1);
});

test('sales: with bettors only, a watcher on a run gets a push to bet, and the sale starts when they say they play', async () => {
  const { engine, publisher, repo, sub, log } = setup();
  const sold: Sales = new Sales(repo, publisher, (publisher as any).sender, new SimulatedPayments(repo), () => Promise.resolve([mk(1.8, 75), mk(1.9, 74)]), {
    triggerRun: 3, bettorsOnly: true, offerCap: 100, offerMinutes: 120, warmupDelayMs: 0, timeUnitMs: 60_000, experiments: TEST_EXPERIMENTS,
  });
  publisher.setListener(sold);
  const win = async () => {
    engine.generateBatch(10);
    const [pick] = (await publisher.publishLatest()).selected;
    await publisher.resolve({ pickId: pick!.id, status: 'won' });
    await sold.processJobs(new Date(Date.now() + 1000));
  };
  for (let i = 0; i < 3; i++) await win();
  assert.ok(!log.some((x) => x.startsWith('offer')), 'no sale to someone who has not shown they bet');
  assert.ok(repo.hasEventSince(sub.id, 'nudge.bet', new Date(Date.now() - 60_000)), 'the push to bet went out');
  assert.equal(repo.getSubscriberById(sub.id)!.state, 'free');
  // A fourth win does not repeat the push (once every 3 days).
  const texts = log.filter((x) => x === 'text').length;
  await win();
  assert.equal(log.filter((x) => x === 'text').length, texts, 'not repeated on the next win');

  // "Not yet": told how to say it next time, still no sale.
  await sold.answerBet(sub, false);
  assert.ok(!log.some((x) => x.startsWith('offer')));
  assert.equal(repo.hasBet(sub.id), false);

  // "Yes, I played them": a free winner, and the run still holds → the sale starts.
  await sold.answerBet(sub, true);
  await sold.processJobs(new Date(Date.now() + 1000));
  assert.equal(repo.hasBet(sub.id), true);
  assert.ok(log.some((x) => x.startsWith('offer streak')), 'warm-up and offer');
  await sold.answerBet(sub, true); // a second tap changes nothing
  assert.equal(log.filter((x) => x.startsWith('offer')).length, 1);
});

test('sales: with bettors only, a member who tapped "La juego" goes straight to the sale', async () => {
  const { engine, publisher, repo, sub, log } = setup();
  const sold: Sales = new Sales(repo, publisher, (publisher as any).sender, new SimulatedPayments(repo), () => Promise.resolve([mk(1.8, 75), mk(1.9, 74)]), {
    triggerRun: 3, bettorsOnly: true, offerCap: 100, offerMinutes: 120, warmupDelayMs: 0, timeUnitMs: 60_000, experiments: TEST_EXPERIMENTS,
  });
  publisher.setListener(sold);
  for (let i = 0; i < 3; i++) {
    engine.generateBatch(10);
    const [pick] = (await publisher.publishLatest()).selected;
    if (i === 0) repo.logEvent(sub.id, 'pick.vote', { pickId: pick!.id, vote: 'like' });
    await publisher.resolve({ pickId: pick!.id, status: 'won' });
    await sold.processJobs(new Date(Date.now() + 1000));
  }
  assert.ok(log.some((x) => x.startsWith('offer streak')));
  assert.ok(!repo.hasEventSince(sub.id, 'nudge.bet', new Date(Date.now() - 60_000)));
  // The offer is recorded with the member's stage at that moment.
  const offer = repo.userEvents(sub.id).find((e) => e.type === 'sent.offer')!;
  assert.ok('stage' in JSON.parse(offer.data));
});

test('sales: after an offer no free pick for an hour, the offer is never about to close, and it always gets a follow-up', async () => {
  const { engine, publisher, repo, sub, log, sales } = setup();
  for (let i = 0; i < 4; i++) {
    engine.generateBatch(10);
    const [pick] = (await publisher.publishLatest()).selected;
    await publisher.resolve({ pickId: pick!.id, status: 'won' });
    await sales.processJobs();
  }
  assert.ok(log.some((l) => l.startsWith('offer ')), 'the offer went out');
  const due = ((repo as any).db.prepare(`SELECT due_at FROM followups WHERE subscriber_id = ? AND status = 'pending' ORDER BY due_at`).all(sub.id) as Array<{ due_at: string }>).map((f) => (Date.parse(f.due_at) - Date.now()) / 60_000);
  assert.ok(due.some((m) => m > 14.5 && m <= 25), `a follow-up 15 to 25 minutes after the offer (got ${due.map((m) => m.toFixed(0))})`);
  assert.ok(!due.some((m) => m < 14.5), 'none earlier than that');
  for (const pb of PLAYBOOKS) assert.ok(pb.steps.some((s) => s.from === 'offer' && s.at >= 15 && s.at <= 25), `${pb.id} reinforces in the window`);

  // A new batch right after the offer: the free pick is held.
  log.length = 0;
  engine.generateBatch(10);
  await publisher.publishLatest();
  await publisher.reconcile();
  assert.ok(!log.includes('pick free'), 'no free pick right after the offer');
  assert.equal(publisher.mayGetFreePick(repo.getSubscriberById(sub.id)!), false);
  // An hour later it is sent.
  repo.markOffered(sub.id, new Date(Date.now() - 61 * 60_000));
  await publisher.reconcile();
  assert.ok(log.includes('pick free'), 'the free pick arrives once the hour has passed');

  // A second member who reaches the sale when the shared offer is past half its time gets a new
  // offer with the full time, not one about to close; and a follow-up even if no playbook step fits.
  const first = repo.activeOffer('stake10', 'streak')!;
  (repo as any).db.prepare(`UPDATE offers SET deadline = ? WHERE id = ?`).run(new Date(Date.now() + 3 * 60_000).toISOString(), first.id);
  const late = repo.upsertSubscriber('2', 'v');
  repo.setLanguage(late.id, 'en');
  await sales.makeOffer(repo.getSubscriberById(late.id)!, 'streak', 4);
  const mine = (repo as any).db.prepare(`SELECT o.* FROM sale_decisions d JOIN offers o ON o.id = d.offer_id WHERE d.subscriber_id = ? ORDER BY o.id DESC`).get(late.id);
  assert.notEqual(mine.id, first.id, 'not the offer that closes in 3 minutes');
  assert.ok(Date.parse(mine.deadline) > Date.now() + 100 * 60_000, 'the full offer time');
  assert.ok((repo as any).db.prepare(`SELECT COUNT(*) AS n FROM followups WHERE subscriber_id = ?`).get(late.id).n >= 1);
});

test('feedback: once a paid pick settles its buyer rates it with stars and writes why, for the owners only', async () => {
  const { publisher, sales, repo, sub, sent } = setup();
  const texts: Array<{ html: string; buttons?: Array<{ text: string; data?: string }> }> = [];
  (sales as any).sender.sendText = async (_s: unknown, html: string, buttons?: Array<{ text: string; data?: string }>) => (texts.push({ html, buttons }), 500 + texts.length);
  const asks = () => texts.filter((t) => t.buttons?.some((b) => b.data?.startsWith('fb:')));
  await sales.makeOffer(sub, 'streak', 4);
  await sales.confirmPurchase(sub, repo.activeOffer('stake10', 'streak')!.id, 'ref');
  assert.equal(asks().length, 0, 'nothing is asked before the pick settles');
  await publisher.resolve({ pickId: sent.stake10!.id, status: 'lost' });

  // After the loss: the guarantee first, then the feedback post with five star buttons on one row.
  assert.equal(asks().length, 1);
  const ask = asks()[0]!;
  assert.ok(texts.indexOf(ask) > texts.findIndex((t) => t.buttons?.some((b) => b.data?.startsWith('guar:'))), 'after the guarantee');
  assert.match(ask.html, /How was your STAKE 10\?/);
  assert.deepEqual(ask.buttons!.map((b) => b.text), ['1 ⭐', '2 ⭐', '3 ⭐', '4 ⭐', '5 ⭐']);
  const id = Number(ask.buttons![0]!.data!.split(':')[1]);
  const me = () => repo.getSubscriberById(sub.id)!;

  // Text before any stars is ordinary text, and someone else's tap does nothing.
  assert.equal(sales.writeFeedback(me(), 'hello'), null);
  assert.equal(sales.rateFeedback(repo.upsertSubscriber('2', 'o'), id, 5), null);
  assert.equal(sales.rateFeedback(sub, id, 6), null);
  // Stars: the post becomes their rating and the invitation to write. They can still change them.
  assert.match(sales.rateFeedback(sub, id, 1)!.html, /^⭐ <b>Thanks/);
  const rated = sales.rateFeedback(sub, id, 2)!;
  assert.match(rated.html, /^⭐⭐ <b>Thanks for your rating\.<\/b>[\s\S]*Only our team reads it\.$/);
  assert.equal(me().awaiting, `feedback:${id}`);
  // Their message is kept once. After it the stars are final and what they write is ordinary text again.
  const fb = sales.writeFeedback(me(), 'The pick lost in the last minute')!;
  assert.deepEqual([fb.product, fb.result, fb.stars, fb.text], ['stake10', 'lost', 2, 'The pick lost in the last minute']);
  assert.equal(me().awaiting, null);
  assert.equal(sales.rateFeedback(sub, id, 5), null);
  assert.equal(sales.writeFeedback(me(), 'again'), null);
  assert.deepEqual(repo.feedbackSummary(), { asked: 1, rated: 1, written: 1, average: 2 });
  // Never asked twice about the same pick.
  await sales.askFeedback(sub, fb.publication_id, PRODUCTS.stake10, 'lost');
  assert.equal(asks().length, 1);
});

test('feedback: after a paid win the stars post replaces "Share my win", and a rating waits one day for its message', async () => {
  const { publisher, sales, repo, sub, sent, log } = setup();
  const texts: Array<{ html: string; buttons?: Array<{ text: string; data?: string }> }> = [];
  (sales as any).sender.sendText = async (_s: unknown, html: string, buttons?: Array<{ text: string; data?: string }>) => (texts.push({ html, buttons }), 500 + texts.length);
  await sales.makeOffer(sub, 'streak', 4);
  await sales.confirmPurchase(sub, repo.activeOffer('stake10', 'streak')!.id, 'ref');
  await publisher.resolve({ pickId: sent.stake10!.id, status: 'won' });
  const buttons = texts.flatMap((t) => t.buttons ?? []).map((b) => b.data ?? '');
  assert.equal(buttons.filter((d) => d.startsWith('fb:')).length, 5, 'one stars post');
  assert.ok(!buttons.some((d) => d.startsWith('testi:')), 'no request to share it with other members');
  assert.ok(log.some((l) => l.startsWith('offer after_win')), 'the next offer still follows a paid win');

  const id = Number(buttons.find((d) => d.startsWith('fb:'))!.split(':')[1]);
  assert.ok(sales.rateFeedback(sub, id, 5));
  // A day later the rating no longer waits: what the member writes then is not feedback.
  assert.equal(sales.writeFeedback(repo.getSubscriberById(sub.id)!, 'what time is the match?', Date.now() + 25 * 3600_000), null);
  assert.equal(repo.getSubscriberById(sub.id)!.awaiting, null);
  assert.deepEqual(repo.feedbackSummary(), { asked: 1, rated: 1, written: 0, average: 5 });
});
