import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { Repo } from '../src/db/repo.js';
import { Publisher, type Sender } from '../src/core/publisher.js';
import { pool } from '../src/core/pool.js';
import type { Pick } from '../src/engine/types.js';

// What only shows with many members: broadcasts that take long enough to overlap with the
// catch-up that runs every minute, and members served at the same time.

const future = new Date(Date.now() + 6 * 3600_000).toISOString();
const mk = (id: string): Pick => ({
  id, sport: 'football', league: 'L', market: 'Goals', selection: 'Under 3.5', homeTeam: 'A', awayTeam: 'B',
  kickoffAt: future, odds: 1.8, confidence: 70, stakePct: 1, analysis: '', status: 'open',
  operator: { id: 'op', name: 'Op', affiliateUrl: 'https://op.example' },
});
const tick = (ms = 2) => new Promise((r) => setTimeout(r, ms));

function setup(members: number, picks: Pick[]) {
  const repo = new Repo(openDb(':memory:'));
  const sent: string[] = [];
  const results: string[] = [];
  let n = 0;
  let inFlight = 0;
  let peak = 0;
  const slow = async <T>(fn: () => T): Promise<T> => {
    peak = Math.max(peak, ++inFlight);
    await tick();
    inFlight--;
    return fn();
  };
  const noop = async () => 0;
  const sender: Sender = {
    sendPick: (s, p) => slow(() => (sent.push(`${s.id}:${p.id}`), ++n)),
    sendResult: (s, _m, p) => slow(() => (results.push(`${s.id}:${p.id}`), ++n)),
    sendSummary: noop, sendOffer: noop, sendImage: noop, sendPlans: noop, sendShareable: noop, sendText: noop,
  };
  const batch = { id: 'b1', generatedAt: new Date().toISOString(), picks };
  const engine = { name: 'fake', getLatestBatch: async () => batch, getPick: async () => null, getOpenPicks: async () => [...picks] } as any;
  const publisher = new Publisher(repo, engine, sender, {
    minOdds: 1.4, picksPerBatch: 2, randomPerMember: true, minLeadMinutes: 30, summaryMinRun: 99, summaryWindow: 18,
    freeLimits: { maxOpen: 3, waitForResults: true },
  });
  for (let i = 1; i <= members; i++) repo.setLanguage(repo.upsertSubscriber(String(1000 + i), null).id, 'es');
  (repo as any).db.exec(`UPDATE subscribers SET created_at = datetime('now', '-1 day')`);
  return { repo, publisher, sent, results, peak: () => peak };
}

test('pool: every item once, never more than the limit at the same time, and it can stop early', async () => {
  let running = 0;
  let peak = 0;
  const done: number[] = [];
  await pool(Array.from({ length: 40 }, (_, i) => i), 7, async (i) => {
    peak = Math.max(peak, ++running);
    await tick(1);
    running--;
    if (i === 3) throw new Error('one failure does not stop the rest');
    done.push(i);
  });
  assert.equal(done.length, 39);
  assert.ok(peak <= 7 && peak > 1, `peak ${peak}`);
  const some: number[] = [];
  await pool([1, 2, 3, 4, 5, 6], 1, async (i) => void some.push(i), () => some.length >= 2);
  assert.deepEqual(some, [1, 2]);
});

test('broadcast: members are served at the same time, and overlapping runs never send a pick twice', async () => {
  const { repo, publisher, sent, peak } = setup(60, [mk('p1'), mk('p2'), mk('p3'), mk('p4'), mk('p5')]);
  // A new batch, the catch-up and a second catch-up, all started at once (as a long broadcast would overlap).
  await Promise.all([publisher.publishLatest(), publisher.sendOwedPicks(), publisher.reconcile(), publisher.sendOwedPicks()]);
  assert.equal(sent.length, 120, 'two picks for each of the 60 members');
  assert.equal(new Set(sent).size, 120, 'no pick twice to the same member');
  for (const s of repo.activeSubscribers()) assert.equal(repo.openPicksOf(s.id).free, 2);
  assert.ok(peak() > 5, `sent in parallel (peak ${peak()})`);
  await publisher.sendOwedPicks();
  assert.equal(sent.length, 120, 'nothing more is owed');
});

test('results: one reply per member even when two runs overlap', async () => {
  const { publisher, sent, results } = setup(40, [mk('p1'), mk('p2'), mk('p3')]);
  await publisher.publishLatest();
  const got = sent.filter((x) => x.endsWith(':p1')).length;
  assert.ok(got > 0);
  await Promise.all([publisher.resolve({ pickId: 'p1', status: 'won' }), publisher.sendOwedResults(), publisher.reconcile()]);
  const replies = results.filter((x) => x.endsWith(':p1'));
  assert.equal(replies.length, got, 'everyone who got the pick gets its result');
  assert.equal(new Set(replies).size, got, 'and only once');
});

test('rule of three: a broadcast and the welcome picks racing for one member never pass 3 open picks', async () => {
  const picks = [mk('p1'), mk('p2'), mk('p3'), mk('p4'), mk('p5')];
  const { repo, publisher, sent } = setup(1, picks);
  await publisher.publishLatest({ send: false }); // stored for everybody, not sent yet
  const member = repo.activeSubscribers()[0]!;
  await Promise.all([publisher.sendOwedPicks(), publisher.sendWelcomePicks(member, 3, picks), publisher.sendOwedPicks()]);
  assert.ok(repo.openPicksOf(member.id).free <= 3, `open picks: ${repo.openPicksOf(member.id).free}`);
  assert.equal(new Set(sent).size, sent.length, 'no pick twice');
  assert.equal(repo.openPicksOf(member.id).free, sent.length);
});
