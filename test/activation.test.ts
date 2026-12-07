import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { Repo, type ImportedMember } from '../src/db/repo.js';
import { Publisher, type Sender } from '../src/core/publisher.js';
import { Activation } from '../src/core/activation.js';
import { activationPromo } from '../src/telegram/templates.js';
import type { Pick } from '../src/engine/types.js';

const BOT = 'einstein_test_bot';
const future = new Date(Date.now() + 6 * 3600_000).toISOString();
const mk = (id: string): Pick => ({
  id, sport: 'football', league: 'L', market: 'Goals', selection: 'Under 3.5', homeTeam: 'A', awayTeam: 'B',
  kickoffAt: future, odds: 1.8, confidence: 70, stakePct: 1, analysis: '', status: 'open',
  operator: { id: 'op', name: 'Op', affiliateUrl: 'https://op.example' },
});
const member = (id: string, lastSeenAt: string | null): ImportedMember => ({ externalId: id, username: null, firstName: 'Ana', lastName: null, joinedAt: '2025-01-01 10:00:00', lastSeenAt });
const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString().replace('T', ' ').slice(0, 19);

function setup(open: Pick[], blocked: string[] = [], groupSize?: number) {
  const repo = new Repo(openDb(':memory:'));
  const picks: string[] = [];
  const promos: string[] = [];
  let n = 0;
  const noop = async () => 0;
  const sender: Sender = {
    sendPick: async (s, p) => (picks.push(`${s.external_id}:${p.id}:${s.language}`), ++n),
    sendResult: noop, sendSummary: noop, sendOffer: noop, sendImage: noop, sendPlans: noop, sendShareable: noop, sendText: noop,
  };
  const engine = { name: 'fake', getLatestBatch: async () => null, getPick: async () => null, getOpenPicks: async () => [...open], getRecord: async () => ({ settled: 18, wins: 11, losses: 7, hitRate: 61, roiPct: 20.3 }) } as any;
  const publisher = new Publisher(repo, engine, sender, { minOdds: 1.4, picksPerBatch: 2, randomPerMember: true, minLeadMinutes: 30, summaryMinRun: 99, summaryWindow: 18, freeLimits: { maxOpen: 3, waitForResults: true }, groupSize }); // as live
  const activation = new Activation(repo, publisher, engine, async (sub, caption) => {
    if (blocked.includes(sub.external_id)) throw new Error("Call to 'sendAnimation' failed! (403: Forbidden: bot was blocked by the user)");
    promos.push(`${sub.external_id}:${caption.slice(0, 40)}`);
    return ++n;
  });
  return { repo, activation, picks, promos, publisher };
}

test('activation: promo then 3 picks in Spanish, most recently active first, each member once', async () => {
  const { repo, activation, picks, promos } = setup([mk('p1'), mk('p2'), mk('p3'), mk('p4')], ['3']);
  repo.importMembers([member('1', daysAgo(40)), member('2', daysAgo(2)), member('3', daysAgo(5))], 'einstein', BOT);
  const report = await activation.run(BOT, null);
  assert.deepEqual({ ...report, stopped: report.stopped ?? null }, { planned: 3, sent: 2, blocked: 1, failed: 0, picks: 6, stopped: null });
  assert.deepEqual(promos.map((p) => p.split(':')[0]), ['2', '1'], 'most recently active first; the blocked one gets nothing');
  assert.equal(picks.filter((p) => p.startsWith('2:')).length, 3);
  assert.ok(picks.every((p) => p.endsWith(':es')), 'picks go out in Spanish');
  const a = repo.getSubscriber('2')!;
  assert.equal(a.language, 'es');
  assert.ok(a.activated_at);
  assert.ok(repo.hasEventType(a.id, 'activation.sent'));
  assert.equal(repo.getSubscriber('3')!.status, 'blocked');
  assert.equal(repo.activeSubscribers().length, 2, 'the activated now get picks like everybody');

  const again = await activation.run(BOT, null);
  assert.equal(again.sent, 0, 'nobody is activated twice');
  assert.equal(promos.length, 2);
});

test('activation: waves by recency, and members who pressed Start themselves are left alone', async () => {
  const { repo, activation, promos } = setup([mk('p1'), mk('p2'), mk('p3')]);
  repo.importMembers([member('1', daysAgo(10)), member('2', daysAgo(100)), member('3', daysAgo(400)), member('4', daysAgo(3))], 'einstein', BOT);
  repo.logEvent(repo.getSubscriber('4')!.id, 'user.joined', {}); // pressed Start, did not choose a language yet
  assert.deepEqual(repo.activationCounts(BOT), { d30: 1, d90: 1, d365: 2, all: 3, activated: 0 });
  assert.deepEqual(repo.activationCounts('other_bot'), { d30: 0, d90: 0, d365: 0, all: 0, activated: 0 }, 'each bot reaches only its own members');
  const r = await activation.run(BOT, 30);
  assert.equal(r.sent, 1);
  assert.deepEqual(promos.map((p) => p.split(':')[0]), ['1']);
  assert.equal(repo.activationCounts(BOT).activated, 1);
});

test('activation: no wave without 3 picks that can be bet on', async () => {
  const soon = new Date(Date.now() + 10 * 60_000).toISOString();
  const { repo, activation, promos } = setup([mk('p1'), mk('p2'), { ...mk('p3'), kickoffAt: soon }]);
  repo.importMembers([member('1', daysAgo(1))], 'einstein', BOT);
  const r = await activation.run(BOT, null);
  assert.equal(r.sent, 0);
  assert.match(r.stopped ?? '', /only 2 picks/);
  assert.equal(promos.length, 0);
  assert.equal(repo.getSubscriber('1')!.activated_at, null, 'still pending for the next wave');
});

test('activation promo: live record, positive ROI only, under the caption limit', () => {
  const text = activationPromo({ settled: 18, wins: 11, losses: 7, hitRate: 61, roiPct: 20.3 }, 'es');
  assert.ok(text.includes('<b>18</b> picks: <b>11 ganados</b> · 7 perdidos'));
  assert.ok(text.includes('+20,3%'));
  assert.ok(!text.includes('/stop'), 'the promo does not point at /stop (owner\'s decision)');
  assert.ok(!activationPromo({ settled: 18, wins: 8, losses: 10, hitRate: 44, roiPct: -3.1 }, 'es').includes('ROI'));
  assert.ok(!activationPromo(null, 'es').includes('📊'));
  const visible = text.replace(/<[^>]+>/g, '');
  assert.ok([...visible].length <= 1024 && visible.length <= 1024, `caption is ${visible.length} characters`);
});

test('activation: a batch that arrives mid-wave is published for everybody, never as a private pick', async () => {
  const open = [mk('p1'), mk('p2'), mk('p3')];
  const { repo, activation } = setup(open);
  repo.importMembers([member('1', daysAgo(1)), member('2', daysAgo(2))], 'einstein', BOT);
  let t = Date.now();
  let calls = 0;
  const report = await activation.run(BOT, null, () => {
    // After the first member, three minutes pass and a new batch appears.
    if (++calls === 4 && open.length === 3) {
      t += 3 * 60_000;
      open.splice(0, 3, mk('n1'), mk('n2'), mk('n3'));
    }
    return t;
  });
  assert.equal(report.sent, 2);
  for (const id of ['p1', 'p2', 'p3', 'n1', 'n2', 'n3']) {
    const pub = repo.getPublicationByPick(id);
    if (pub) assert.equal(pub.audience, 'all', `${id} is published for everybody`);
  }
  assert.ok(repo.getPublicationByPick('n1'), 'the new batch was published');
});

test('activation: nobody ends up with more than 3 open picks', async () => {
  const { repo, activation, picks, publisher } = setup([mk('p1'), mk('p2'), mk('p3'), mk('p4')]);
  repo.importMembers([member('1', daysAgo(1))], 'einstein', BOT);
  // A regular publish reached them a moment before the wave did: one pick already open.
  const m = repo.getSubscriber('1')!;
  repo.setLanguage(m.id, 'es');
  const pubId = repo.insertPublication(mk('p4'), 'b1', 'free', 'all');
  repo.insertDelivery({ publication_id: pubId, subscriber_id: m.id, kind: 'pick', message_id: 1 });
  const sent = await publisher.sendWelcomePicks(repo.getSubscriber('1')!, 3, [mk('p1'), mk('p2'), mk('p3')]);
  assert.equal(sent.length, 2, '1 open + 2 new = 3');
  assert.equal(repo.openPicksOf(m.id).free, 3);
  assert.equal(picks.length, 2);
  // Full: nothing more goes out.
  assert.equal((await publisher.sendWelcomePicks(repo.getSubscriber('1')!, 3, [mk('p1'), mk('p2'), mk('p3')])).length, 0);
  void activation;
});

test('activation: each group of the wave gets the same three picks, and groups differ', async () => {
  const at = (id: string, hours: number): Pick => ({ ...mk(id), kickoffAt: new Date(Date.now() + hours * 3600_000).toISOString() });
  const { repo, activation, picks } = setup([at('p1', 5), at('p2', 6), at('p3', 7), at('p4', 8), at('p5', 9)], [], 3);
  repo.importMembers([1, 2, 3, 4, 5, 6].map((i) => member(String(i), daysAgo(i))), 'einstein', BOT);
  const report = await activation.run(BOT, null);
  assert.equal(report.sent, 6);
  const got = (id: string) => picks.filter((p) => p.startsWith(`${id}:`)).map((p) => p.split(':')[1]).sort().join('+');
  assert.deepEqual([got('1'), got('2'), got('3')], ['p1+p2+p3', 'p1+p2+p3', 'p1+p2+p3'], 'the three most recently active: group 1');
  assert.deepEqual([got('4'), got('5'), got('6')], ['p2+p3+p4', 'p2+p3+p4', 'p2+p3+p4'], 'group 2 starts one pick further');
  assert.deepEqual([1, 2, 3, 4, 5, 6].map((i) => repo.getSubscriber(String(i))!.grp), [1, 1, 1, 2, 2, 2], 'and they join the groups for the next batch');
});
