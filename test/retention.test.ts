import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Publisher, type Sender } from '../src/core/publisher.js';
import { Retention } from '../src/core/retention.js';
import { openDb } from '../src/db/index.js';
import { Repo } from '../src/db/repo.js';
import { MockEngine } from '../src/engine/mockEngine.js';
import type { Pick } from '../src/engine/types.js';

const future = new Date(Date.now() + 3 * 3600_000).toISOString();
let n = 0;
const mk = (odds: number): Pick => ({
  id: `r${++n}`, sport: 'football', league: 'L', market: 'Goals', selection: 'Under 3.5', homeTeam: 'A', awayTeam: 'B',
  kickoffAt: future, odds, confidence: 70, stakePct: 1, analysis: '', status: 'open',
  operator: { id: 'op', name: 'Op', affiliateUrl: 'https://op.example' },
});

function setup(language = 'en') {
  const repo = new Repo(openDb(':memory:'));
  const out: Array<{ kind: string; text: string; share?: string }> = [];
  let id = 0;
  const sender = {
    sendPick: async () => ++id,
    sendResult: async () => ++id,
    sendSummary: async () => ++id,
    sendText: async (_s: any, html: string) => (out.push({ kind: 'text', text: html }), ++id),
    sendShareable: async (_s: any, _png: any, caption: string, share: string) => (out.push({ kind: 'share', text: caption, share }), ++id),
  } as unknown as Sender;
  const publisher = new Publisher(repo, new MockEngine(), sender, { minOdds: 1.4, picksPerBatch: 3, minLeadMinutes: 30, summaryMinRun: 99, summaryWindow: 18 });
  const retention = new Retention(repo, publisher, sender);
  const sub = repo.upsertSubscriber('1', 'ana');
  repo.setLanguage(sub.id, language);
  /** The member received a pick and it was settled. */
  const settle = async (odds: number, status: 'won' | 'lost', at?: Date) => {
    const pick = mk(odds);
    const pubId = repo.insertPublication(pick, 'b', 'free', 'direct');
    await publisher.deliver(repo.getSubscriberById(sub.id)!, pubId, 'pick', async () => ++id, {});
    repo.resolvePublication(pubId, status, null);
    if (at) (repo as any).db.prepare(`UPDATE publications SET resolved_at = ? WHERE id = ?`).run(at.toISOString().slice(0, 19).replace('T', ' '), pubId);
  };
  /** Sender that fails from now on (network down). */
  const breakSender = () => {
    (sender as any).sendText = async () => {
      throw new Error('network down');
    };
  };
  return { repo, retention, sub, out, settle, breakSender, me: () => repo.getSubscriberById(sub.id)! };
}

test('weekly recap: sent on Monday after a good week, once per week, also after a restart', async () => {
  const { retention, out, settle, repo } = setup();
  const monday = new Date('2026-12-07T10:00:00Z'); // a Monday
  assert.equal(monday.getUTCDay(), 1);
  const lastWeek = new Date(monday.getTime() - 2 * 86_400_000);
  await settle(1.8, 'won', lastWeek);
  await settle(2.1, 'won', lastWeek);
  await settle(1.6, 'lost', lastWeek);
  assert.equal(await retention.runWeeklyRecaps(new Date('2026-12-06T10:00:00Z')), 0, 'only on Mondays');
  assert.equal(await retention.runWeeklyRecaps(new Date('2026-12-07T07:00:00Z')), 0, 'not before 09:00 UTC');
  assert.equal(await retention.runWeeklyRecaps(monday), 1);
  assert.equal(await retention.runWeeklyRecaps(new Date(monday.getTime() + 3600_000)), 0, 'once per week');
  // "Restart in the middle": the week flag is lost, but the member's own event stops a repeat.
  repo.setMeta('recap_week', '');
  (repo as any).db.prepare(`UPDATE events SET created_at = ? WHERE type = 'recap.sent'`).run('2026-12-07 10:00:00');
  assert.equal(await retention.runWeeklyRecaps(new Date(monday.getTime() + 2 * 3600_000)), 0);
  assert.equal(out.filter((o) => o.kind === 'share').length, 1);
});

test('weekly recap on demand: good week → shareable with real numbers; bad week → plain numbers, nothing to share', async () => {
  const good = setup('es');
  await good.settle(1.8, 'won');
  await good.settle(2.1, 'won');
  await good.settle(1.6, 'lost');
  assert.deepEqual(good.retention.weekOf(good.me()), { wins: 2, losses: 1, total: 3, rate: 66, bestOdds: 2.1, bestRun: 2 });
  await good.retention.sendRecap(good.me(), new Date(), true);
  assert.equal(good.out[0]!.kind, 'share');
  assert.ok(good.out[0]!.text.includes('TU SEMANA') && good.out[0]!.text.includes('2 ganados'));
  assert.ok(good.out[0]!.share!.includes('2/3'));

  const bad = setup();
  await bad.settle(1.8, 'lost');
  await bad.settle(2.1, 'lost');
  await bad.settle(1.6, 'won');
  assert.equal(await bad.retention.sendRecap(bad.me()), false, 'a bad week is never pushed');
  await bad.retention.sendRecap(bad.me(), new Date(), true);
  assert.equal(bad.out[0]!.kind, 'text');
});

test('win-back: nothing for active members, nor when the record is not a winning one', async () => {
  const active = setup();
  (active.repo as any).db.prepare(`UPDATE subscribers SET created_at = datetime('now', '-10 days'), last_seen_at = NULL WHERE id = ?`).run(active.sub.id);
  await active.settle(1.8, 'won');
  await active.settle(2.0, 'won');
  active.repo.touchSubscriber(active.sub.id, {}); // they did something today
  assert.equal(await active.retention.runWinBack(), 0, 'seen today');

  const losing = setup();
  (losing.repo as any).db.prepare(`UPDATE subscribers SET created_at = datetime('now', '-10 days'), last_seen_at = NULL WHERE id = ?`).run(losing.sub.id);
  await losing.settle(1.8, 'lost');
  await losing.settle(1.9, 'lost');
  await losing.settle(1.9, 'won');
  assert.equal(await losing.retention.runWinBack(), 0, 'a losing week is never used to win someone back');
  assert.equal(losing.out.length, 0);
});

test('win-back: silent member with a winning last week gets it once', async () => {
  const { repo, retention, out, settle, sub } = setup();
  // Joined 10 days ago, never active since.
  (repo as any).db.prepare(`UPDATE subscribers SET created_at = datetime('now', '-10 days'), last_seen_at = NULL WHERE id = ?`).run(sub.id);
  await settle(1.8, 'won');
  await settle(2.0, 'won');
  await settle(1.5, 'lost');
  assert.equal(await retention.runWinBack(), 1);
  assert.ok(out[0]!.text.includes('We miss you') && out[0]!.text.includes('2 won'));
  assert.equal(await retention.runWinBack(), 0, 'never twice');
});

test('win-back: a failed send is not counted as sent and is retried, at most 3 times; Premium members are left alone', async () => {
  const { repo, retention, settle, sub, breakSender } = setup();
  (repo as any).db.prepare(`UPDATE subscribers SET created_at = datetime('now', '-10 days'), last_seen_at = NULL WHERE id = ?`).run(sub.id);
  await settle(1.8, 'won');
  await settle(2.0, 'won');
  breakSender();
  for (let i = 0; i < 5; i++) assert.equal(await retention.runWinBack(), 0);
  const count = (type: string) => repo.userEvents(sub.id).filter((e) => e.type === type).length;
  assert.equal(count('winback.sent'), 0);
  assert.equal(count('winback.failed'), 3, 'then the member is left alone');

  const premium = setup();
  (premium.repo as any).db.prepare(`UPDATE subscribers SET created_at = datetime('now', '-10 days'), last_seen_at = NULL WHERE id = ?`).run(premium.sub.id);
  await premium.settle(1.8, 'won');
  await premium.settle(2.0, 'won');
  premium.repo.addSubscription({ subscriberId: premium.sub.id, planId: 'premium-week', days: 7, amount: 19.99, currency: 'EUR', provider: 'kunfupay' });
  assert.equal(await premium.retention.runWinBack(), 0, 'a paying member who just reads is not "gone"');
});
