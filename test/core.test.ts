import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectPicks } from '../src/core/selection.js';
import { computeStats } from '../src/core/stats.js';
import { Publisher, type Sender } from '../src/core/publisher.js';
import { openDb } from '../src/db/index.js';
import { Repo } from '../src/db/repo.js';
import { MockEngine } from '../src/engine/mockEngine.js';
import type { Pick } from '../src/engine/types.js';

const future = new Date(Date.now() + 3 * 3600_000).toISOString();
const mk = (id: string, odds: number, confidence: number, extra: Partial<Pick> = {}): Pick => ({
  id, sport: 'football', league: 'L', market: 'Goals', selection: 'Under 3.5', homeTeam: 'A', awayTeam: 'B',
  kickoffAt: future, odds, confidence, stakePct: 1, analysis: '', status: 'open',
  operator: { id: 'op', name: 'Op', affiliateUrl: 'https://op.example' }, ...extra,
});

test('selection: odds >= 1.40 inclusive, top 3 by confidence', () => {
  const picks = [mk('a', 1.39, 99), mk('b', 1.4, 80), mk('c', 1.9, 70), mk('d', 2, 60), mk('e', 1.5, 90)];
  const out = selectPicks(picks, { minOdds: 1.4, count: 3, minLeadMinutes: 30 });
  assert.deepEqual(out.map((p) => p.id), ['e', 'b', 'c']);
});

test('selection: skips picks kicking off within 30 minutes', () => {
  const soon = new Date(Date.now() + 10 * 60_000).toISOString();
  const out = selectPicks([mk('a', 1.5, 90, { kickoffAt: soon }), mk('b', 1.5, 80)], { minOdds: 1.4, count: 3, minLeadMinutes: 30 });
  assert.deepEqual(out.map((p) => p.id), ['b']);
});

test('selection: ties broken by the random source', () => {
  const picks = [mk('a', 1.5, 70), mk('b', 1.5, 70)];
  const rules = { minOdds: 1.4, count: 1, minLeadMinutes: 0 };
  const seq = (vals: number[]) => () => vals.shift()!;
  assert.equal(selectPicks(picks, rules, Date.now(), seq([0.9, 0.1]))[0]!.id, 'b');
  assert.equal(selectPicks(picks, rules, Date.now(), seq([0.1, 0.9]))[0]!.id, 'a');
});

test('stats: draws excluded, draws do not break the run, loss resets', () => {
  const s = (status: 'won' | 'lost' | 'void') => ({ status });
  const st = computeStats([s('won'), s('void'), s('won'), s('lost'), s('won')]); // newest first
  assert.equal(st.wins, 3);
  assert.equal(st.total, 4);
  assert.equal(st.draws, 1);
  assert.equal(st.rate, 75);
  assert.equal(st.run, 2);
});

test('publisher: publish once, reply to each pick post, summary after run of 4', async () => {
  const repo = new Repo(openDb(':memory:'));
  const engine = new MockEngine();
  const log: string[] = [];
  let id = 100;
  const sender: Sender = {
    sendPick: async (sub, pick) => (log.push(`pick ${sub.external_id} ${pick.id}`), ++id),
    sendResult: async (sub, replyTo, _pick, status) => (log.push(`result ${sub.external_id} ${status} ->${replyTo}`), ++id),
    sendSummary: async (sub, _w, stats) => (log.push(`summary ${sub.external_id} ${stats.wins}/${stats.total}`), ++id),
    sendOffer: async (sub) => (log.push(`offer ${sub.external_id}`), ++id),
    sendImage: async () => 0,
    sendText: async (sub) => (log.push(`text ${sub.external_id}`), ++id),
  };
  const publisher = new Publisher(repo, engine, sender, {
    minOdds: 1.4, picksPerBatch: 3, minLeadMinutes: 30, summaryMinRun: 4, summaryWindow: 18,
  });
  const sub = repo.upsertSubscriber('42', 'tester');
  repo.setLanguage(sub.id, 'en');

  const picks: Pick[] = [];
  for (let b = 0; b < 2; b++) {
    engine.generateBatch(10);
    const report = await publisher.publishLatest();
    assert.ok(report.selected.length > 0);
    assert.ok(report.selected.every((p) => p.odds >= 1.4));
    picks.push(...report.selected);
    assert.equal((await publisher.publishLatest()).skipped, 'batch already published');
  }

  const statuses = ['won', 'void', 'won', 'won', 'won'] as const;
  for (let i = 0; i < statuses.length; i++) {
    const out = await publisher.resolve({ pickId: picks[i]!.id, status: statuses[i]! });
    assert.equal(out?.replies, 1);
    assert.equal(out?.summarySent, i === statuses.length - 1, `summary only at run 4 (i=${i})`);
  }
  assert.equal(await publisher.resolve({ pickId: picks[0]!.id, status: 'lost' }), null, 'already resolved');
  assert.ok(log.some((l) => l === 'summary 42 4/4'));
  assert.ok(log.some((l) => /^result 42 void ->\d+$/.test(l)));
});

test('discount: measured against the regular price, none when not cheaper', async () => {
  const { discountPct, PRODUCTS } = await import('../src/core/products.js');
  const p = { ...PRODUCTS.stake10, regularPrice: 29.99 };
  assert.equal(discountPct(p, 14.99), 50);
  assert.equal(discountPct(p, 19.99), 33);
  assert.equal(discountPct(p, 29.99), null);
  assert.equal(discountPct({ ...p, regularPrice: undefined }, 9.99), null);
});

test('pricing: first purchase cheapest, then user streak and odds raise the price', async () => {
  const { choosePrice } = await import('../src/core/pricing.js');
  assert.equal(choosePrice({ purchases: 0, userRun: 0, odds: 2.05 }).price, 4.99, 'first purchase: always cheapest');
  assert.equal(choosePrice({ purchases: 1, userRun: 1, odds: 1.7 }).price, 9.99, 'bought before');
  assert.equal(choosePrice({ purchases: 3, userRun: 3, odds: 1.7 }).price, 14.99, '3 wins in a row');
  assert.equal(choosePrice({ purchases: 5, userRun: 5, odds: 1.7 }).price, 19.99, '5 wins in a row');
  assert.equal(choosePrice({ purchases: 1, userRun: 0, odds: 1.95 }).price, 14.99, 'high odds: one level up');
  assert.equal(choosePrice({ purchases: 6, userRun: 6, odds: 2.1 }).price, 19.99, 'never above the top');
});

test('publisher: sendNextPickTo gives each user the next pick they have not received', async () => {
  const repo = new Repo(openDb(':memory:'));
  const engine = new MockEngine();
  let id = 0;
  const got: string[] = [];
  const sender = { sendPick: async (_s: any, p: Pick) => (got.push(p.id), ++id) } as unknown as Sender;
  const publisher = new Publisher(repo, engine, sender, { minOdds: 1.4, picksPerBatch: 3, minLeadMinutes: 30, summaryMinRun: 4, summaryWindow: 18 });
  const sub = repo.upsertSubscriber('9', 'x');
  repo.setLanguage(sub.id, 'en');
  const batch = engine.generateBatch(4);
  const eligible = batch.picks.filter((p) => p.odds >= 1.4).length;
  for (let i = 0; i < eligible; i++) assert.ok(await publisher.sendNextPickTo(sub));
  assert.equal(await publisher.sendNextPickTo(sub), null, 'nothing left in this batch');
  assert.equal(new Set(got).size, eligible, 'never the same pick twice');
});
