import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { Repo } from '../src/db/repo.js';
import { STAGES, funnelLine, funnelMessage, refreshFunnel, stageOf } from '../src/core/funnel.js';
import type { Pick } from '../src/engine/types.js';

const mk = (id: string): Pick => ({
  id, sport: 'football', league: 'L', market: 'Goals', selection: 'Under 3.5', homeTeam: 'A', awayTeam: 'B',
  kickoffAt: new Date(Date.now() + 6 * 3600_000).toISOString(), odds: 1.8, confidence: 70, stakePct: 1, analysis: '', status: 'open',
  operator: { id: 'op', name: 'Op', affiliateUrl: 'https://op.example' },
});
const none = { bets: 0, betWins: 0, purchases: 0, premium: false, paid: [] as string[] };

test('funnel: the ten stages, from what a member has done', () => {
  assert.equal(stageOf(none), 1, 'watching');
  assert.equal(stageOf({ ...none, bets: 2 }), 2, 'places free bets');
  assert.equal(stageOf({ ...none, bets: 2, betWins: 1 }), 3, 'free winner');
  assert.equal(stageOf({ ...none, purchases: 1 }), 4, 'new buyer, paid pick still open');
  assert.equal(stageOf({ ...none, purchases: 1, paid: ['won'] }), 5, 'happy new buyer');
  assert.equal(stageOf({ ...none, purchases: 1, paid: ['lost'] }), 6, 'disappointed new buyer');
  assert.equal(stageOf({ ...none, purchases: 2, paid: ['won', 'lost'] }), 7, 'happy repeat buyer');
  assert.equal(stageOf({ ...none, purchases: 2, paid: ['lost', 'won'] }), 8, 'disappointed repeat buyer');
  assert.equal(stageOf({ ...none, purchases: 3, paid: ['won'] }), 9, 'super buyer by purchases');
  assert.equal(stageOf({ ...none, purchases: 1, premium: true, paid: ['lost'] }), 9, 'super buyer by paid Premium, one loss does not change it');
  assert.equal(stageOf({ ...none, purchases: 4, premium: true, paid: ['lost', 'lost', 'won'] }), 10, 'two paid losses in a row: super disappointed');
  assert.equal(stageOf({ ...none, purchases: 1, paid: ['lost', 'lost'] }), 6, 'a first-time buyer is disappointed, not super disappointed');
  assert.equal(STAGES.length, 11);
});

function setup() {
  const db = openDb(':memory:');
  const repo = new Repo(db);
  const member = (id: string) => {
    const s = repo.upsertSubscriber(id, null);
    repo.setLanguage(s.id, 'es');
    return s.id;
  };
  const pub = (pickId: string, product = 'free') => repo.insertPublication(mk(pickId), 'b1', product, product === 'free' ? 'all' : 'direct');
  const deliver = (publicationId: number, subscriberId: number) => repo.insertDelivery({ publication_id: publicationId, subscriber_id: subscriberId, kind: 'pick', message_id: 1 });
  const buy = (subscriberId: number) => db.prepare(`INSERT INTO purchases (offer_id, subscriber_id, provider, amount, currency, status) VALUES (1, ?, 'simulated', 9.99, 'EUR', 'paid')`).run(subscriberId);
  return { db, repo, member, pub, deliver, buy };
}

test('funnel: every member is placed from what the bot recorded, and moves are counted', () => {
  const { db, repo, member, pub, deliver, buy } = setup();
  repo.importMembers([{ externalId: '900', username: null, firstName: 'X', lastName: null, joinedAt: null, lastSeenAt: null }], 'einstein', 'x_bot');
  const [watcher, bettor, winner, buyer, gone] = ['1', '2', '3', '4', '5'].map(member) as [number, number, number, number, number];
  const free = pub('f1');
  const freeWon = pub('f2');
  repo.logEvent(bettor, 'pick.vote', { pickId: 'f1', vote: 'like' });
  repo.logEvent(winner, 'pick.vote', { pickId: 'f2', vote: 'like' });
  repo.logEvent(watcher, 'pick.vote', { pickId: 'f1', vote: 'like' });
  repo.logEvent(watcher, 'pick.vote', { pickId: 'f1', vote: 'dislike' }); // changed their mind: not a bet
  repo.resolvePublication(freeWon, 'won', null);
  const paid = pub('s1', 'stake10');
  deliver(paid, buyer);
  buy(buyer);
  repo.setBlocked(gone);
  void free;

  const first = refreshFunnel(repo);
  assert.deepEqual(first.stages, [1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0], 'not activated, watching, betting, free winner, new buyer');
  assert.deepEqual([first.left, first.leftBuyers], [1, 0]);
  assert.deepEqual(first.movesToday, [], 'the first placement is not a move');
  assert.equal(repo.getSubscriberById(winner)!.stage, 3);

  // The bettor's pick wins, the buyer's paid pick loses and then they buy again and win.
  repo.resolvePublication(free, 'won', null);
  repo.resolvePublication(paid, 'lost', null);
  let again = refreshFunnel(repo);
  assert.equal(repo.getSubscriberById(bettor)!.stage, 3);
  assert.equal(repo.getSubscriberById(buyer)!.stage, 6, 'disappointed new buyer');
  assert.deepEqual(again.movesToday, [{ from: 2, to: 3, n: 1 }, { from: 4, to: 6, n: 1 }]);
  const paid2 = pub('s2', 'stake10');
  deliver(paid2, buyer);
  buy(buyer);
  repo.resolvePublication(paid2, 'won', null);
  again = refreshFunnel(repo);
  assert.equal(repo.getSubscriberById(buyer)!.stage, 7, 'happy repeat buyer');
  // A buyer who leaves is a lost client.
  db.exec(`UPDATE subscribers SET status = 'blocked' WHERE id = ${buyer}`);
  again = refreshFunnel(repo);
  assert.deepEqual([again.left, again.leftBuyers], [2, 1]);

  // Day by day, worked back from the moves: undoing yesterday's moves gives the day before.
  db.exec(`UPDATE funnel_moves SET day = date('now', '-1 day')`);
  db.exec(`INSERT INTO funnel_moves (day, from_stage, to_stage, n) VALUES (date('now', '-2 days'), 0, 1, 1)`);
  db.exec(`UPDATE subscribers SET created_at = datetime('now', '-3 days')`);
  // A new member who bets in their first minutes is placed straight into stage 2: no move is counted.
  repo.logEvent(member('6'), 'pick.vote', { pickId: pub('f3') && 'f3', vote: 'like' });
  refreshFunnel(repo);
  assert.deepEqual(
    repo.funnelHistory(30).map((h) => h.stages.slice(0, 8)),
    [
      [null, null, 1, 1, 1, 0, 0, 0],
      [null, null, 0, 2, 0, 0, 0, 1],
      [null, null, 1, 2, 0, 0, 0, 1],
    ],
    'betting, free winner and new buyer before the moves; two free winners and a happy repeat buyer after; today a new member betting',
  );

  const text = funnelMessage(again);
  assert.ok(text.includes('3 · Free winner: <b>2</b>') && text.includes('Not activated yet: 1') && text.includes('buyers lost: 1'));
  assert.ok(text.includes('2→3: <b>1</b>'));
  assert.ok(funnelLine(again).includes('free winners <b>2</b>'));
});

test('activity: members who did something, by button and command (members, not taps)', () => {
  const { repo, member } = setup();
  const [a, b, c] = ['1', '2', '3'].map(member) as [number, number, number];
  repo.importMembers([{ externalId: '900', username: null, firstName: 'X', lastName: null, joinedAt: null, lastSeenAt: null }], 'einstein', 'x_bot');
  for (const id of [a, b, c]) repo.setActivated(id);
  repo.logEvent(a, 'user.tap', { data: 'pick:like:p1' });
  repo.logEvent(a, 'user.tap', { data: 'pick:like:p2' }); // the same member twice: one member
  repo.logEvent(b, 'user.tap', { data: 'pick:dislike:p1' });
  repo.logEvent(b, 'user.tap', { data: 'act:lang' });
  repo.logEvent(b, 'user.command', { command: 'stats', args: '' });
  repo.logEvent(c, 'user.message', { text: 'hola' });
  const out = repo.activity(new Date(Date.now() - 3600_000));
  assert.equal(out.activated, 3);
  assert.equal(out.interacted, 3);
  assert.deepEqual(out.buttons.find((x) => x.label === 'like'), { label: 'like', members: 1, taps: 2 });
  assert.equal(out.buttons.find((x) => x.label === 'skip')!.members, 1);
  assert.equal(out.buttons.find((x) => x.label === 'change_language')!.members, 1);
  assert.deepEqual(out.commands, [{ command: 'stats', members: 1 }]);
  assert.equal(out.wrote, 1);
  // Nothing in a window that starts later.
  assert.equal(repo.activity(new Date(Date.now() + 3600_000)).interacted, 0);
});
