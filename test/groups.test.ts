import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { Repo } from '../src/db/repo.js';
import { Publisher, type Sender } from '../src/core/publisher.js';
import type { Pick } from '../src/engine/types.js';

// Picks by group: the same picks for everyone in a group, different between groups, and a group
// whose turn comes later gets picks that start later.

const inMinutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
const mk = (id: string, kickoffInMin: number): Pick => ({
  id, sport: 'football', league: 'L', market: 'Goals', selection: 'Under 3.5', homeTeam: 'A', awayTeam: 'B',
  kickoffAt: inMinutes(kickoffInMin), odds: 1.8, confidence: 70, stakePct: 1, analysis: '', status: 'open',
  operator: { id: 'op', name: 'Op', affiliateUrl: 'https://op.example' },
});

function setup(members: number, picks: Pick[], opts: { groupSize: number; sendRate?: number; concurrency?: number }) {
  const db = openDb(':memory:');
  const repo = new Repo(db);
  const sent: Array<{ sid: number; pick: string }> = [];
  let n = 0;
  const noop = async () => 0;
  const sender: Sender = {
    sendPick: async (s, p) => (sent.push({ sid: s.id, pick: p.id }), ++n),
    sendResult: noop, sendSummary: noop, sendOffer: noop, sendImage: noop, sendPlans: noop, sendShareable: noop, sendText: noop,
  };
  let batch = { id: 'b1', generatedAt: new Date().toISOString(), picks };
  const engine = { name: 'fake', getLatestBatch: async () => batch, getPick: async () => null, getOpenPicks: async () => [...batch.picks] } as any;
  const publisher = new Publisher(repo, engine, sender, {
    minOdds: 1.4, picksPerBatch: 2, randomPerMember: true, minLeadMinutes: 30, summaryMinRun: 99, summaryWindow: 18,
    freeLimits: { maxOpen: 3, waitForResults: true }, groupSize: opts.groupSize, sendRate: opts.sendRate, concurrency: opts.concurrency,
  });
  for (let i = 1; i <= members; i++) repo.setLanguage(repo.upsertSubscriber(String(1000 + i), null).id, 'es');
  // Member 1 was active most recently, member N longest ago: that is the order of the groups.
  db.exec(`UPDATE subscribers SET created_at = datetime('now', '-30 days'), last_seen_at = datetime('now', '-' || id || ' hours')`);
  const picksOf = (sid: number) => sent.filter((x) => x.sid === sid).map((x) => x.pick).sort().join('+');
  return { db, repo, publisher, sent, picksOf, setBatch: (b: typeof batch) => (batch = b) };
}

test('groups: made by priority (Premium, then buyers, then the most recently active)', () => {
  const { db, repo } = setup(12, [], { groupSize: 5 });
  // Member 12 (least active) has Premium, member 11 once bought something.
  db.prepare(`INSERT INTO subscriptions (subscriber_id, plan_id, starts_at, ends_at, amount, currency, provider) VALUES (12, 'premium-week', datetime('now'), ?, 9.99, 'EUR', 'simulated')`).run(new Date(Date.now() + 86_400_000).toISOString());
  db.prepare(`INSERT INTO purchases (offer_id, subscriber_id, provider, amount, currency, status) VALUES (1, 11, 'simulated', 9.99, 'EUR', 'paid')`).run();
  assert.equal(repo.regroup(5), 3);
  const grp = (id: number) => repo.getSubscriberById(id)!.grp;
  assert.deepEqual([grp(12), grp(11), grp(1), grp(2), grp(3)], [1, 1, 1, 1, 1], 'Premium, the buyer, then the three most recently active');
  assert.deepEqual([grp(4), grp(8), grp(9), grp(10)], [2, 2, 3, 3]);
  assert.deepEqual(repo.groupOverview().map((g) => g.members), [5, 5, 2]);
});

test('groups: everyone in a group gets the same two picks, and groups differ', async () => {
  const picks = [mk('p1', 300), mk('p2', 310), mk('p3', 320), mk('p4', 330), mk('p5', 340)];
  const { repo, publisher, sent, picksOf } = setup(30, picks, { groupSize: 10, concurrency: 1 }); // one at a time, to see the order
  await publisher.publishLatest();
  assert.equal(sent.length, 60, 'two picks each');
  const pairOfGroup = new Map<number, Set<string>>();
  for (const m of repo.activeSubscribers()) {
    const set = pairOfGroup.get(m.grp!) ?? new Set();
    set.add(picksOf(m.id));
    pairOfGroup.set(m.grp!, set);
  }
  assert.equal(pairOfGroup.size, 3);
  for (const [g, pairs] of pairOfGroup) assert.equal(pairs.size, 1, `group ${g} got one and the same pair: ${[...pairs]}`);
  assert.deepEqual([1, 2, 3].map((g) => [...pairOfGroup.get(g)!][0]), ['p1+p2', 'p2+p3', 'p3+p4'], 'each group starts one pick further');
  // The group's picks are stored: they are its record.
  assert.deepEqual(repo.groupPicks('b1', 2).map((id) => repo.getPublication(id)!.pick_id), ['p2', 'p3']);
  // The first group is sent first.
  assert.deepEqual([...new Set(sent.slice(0, 20).map((x) => repo.getSubscriberById(x.sid)!.grp))], [1]);
});

test('groups: a group whose turn comes later gets picks that start later', async () => {
  // Slow on purpose: 10 members × 2 picks at 0.01 messages a second is 33 minutes per group.
  const picks = [mk('p1', 40), mk('p2', 80), mk('p3', 120), mk('p4', 200), mk('p5', 300)];
  const { repo, publisher, picksOf } = setup(30, picks, { groupSize: 10, sendRate: 0.01 });
  await publisher.publishLatest();
  const pair = (g: number) => picksOf(repo.activeSubscribers().find((m) => m.grp === g)!.id);
  // Group 1 ends at +33 min: with 30 minutes to bet it needs kickoffs from +63 min → p2, p3.
  // Group 2 ends at +67 min → from +97 min → p3, p4. Group 3 ends at +100 min → from +130 min → p4, p5.
  assert.deepEqual([pair(1), pair(2), pair(3)], ['p2+p3', 'p3+p4', 'p4+p5']);
});

test('groups: a member served later gets the same picks as the rest of their group', async () => {
  const picks = [mk('p1', 300), mk('p2', 310), mk('p3', 320), mk('p4', 330)];
  const { db, repo, publisher, picksOf } = setup(20, picks, { groupSize: 10 });
  repo.regroup(10);
  assert.equal(repo.getSubscriberById(15)!.grp, 2);
  // Member 15 (group 2) has stopped the bot when the batch goes out.
  db.exec(`UPDATE subscribers SET status = 'stopped' WHERE id = 15`);
  await publisher.publishLatest();
  assert.equal(picksOf(15), '');
  db.exec(`UPDATE subscribers SET status = 'active' WHERE id = 15`);
  await publisher.sendOwedPicks(); // the catch-up
  assert.equal(picksOf(15), picksOf(14), 'the same pair as a member of their group');
  assert.equal(repo.groupPicks('b1', 2).length, 2, 'the group was not given new picks for it');
});

test('groups: the record of each group comes from the picks it was given', async () => {
  const picks = [mk('p1', 300), mk('p2', 310), mk('p3', 320)];
  const { repo, publisher } = setup(20, picks, { groupSize: 10 });
  await publisher.publishLatest();
  await publisher.resolve({ pickId: 'p1', status: 'won' }); // group 1 has p1+p2, group 2 has p2+p3
  await publisher.resolve({ pickId: 'p3', status: 'lost' });
  assert.deepEqual(repo.groupOverview(), [
    { grp: 1, members: 10, won: 1, lost: 0, void: 0, open: 1, streak: 1 },
    { grp: 2, members: 10, won: 0, lost: 1, void: 0, open: 1, streak: -1 },
  ]);
});
