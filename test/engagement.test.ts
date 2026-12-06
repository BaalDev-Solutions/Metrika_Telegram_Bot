import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { Repo } from '../src/db/repo.js';
import { engagementBoard, engagementOf } from '../src/core/engagement.js';

const DAY = 86_400_000;

function setup() {
  const repo = new Repo(openDb(':memory:'));
  const db = (repo as any).db;
  const user = (ext: string, joinedDaysAgo: number) => {
    const s = repo.upsertSubscriber(ext, ext);
    repo.setLanguage(s.id, 'en');
    db.prepare(`UPDATE subscribers SET created_at = datetime('now', ?) WHERE id = ?`).run(`-${joinedDaysAgo} days`, s.id);
    return repo.getSubscriberById(s.id)!;
  };
  /** An event `daysAgo` days in the past. */
  const act = (subId: number, type: string, data: object, daysAgo = 0) => {
    repo.logEvent(subId, type, data);
    db.prepare(`UPDATE events SET created_at = datetime('now', ?) WHERE id = (SELECT MAX(id) FROM events)`).run(`-${daysAgo} days`);
  };
  return { repo, user, act };
}

test('engagement: actions add up into parts, levels follow the score, new members are not judged', () => {
  const { repo, user, act } = setup();
  const hot = user('hot', 20);
  for (let i = 0; i < 6; i++) {
    act(hot.id, 'user.tap', {});
    act(hot.id, 'pick.vote', { pickId: `p${i}`, vote: 'like' });
    act(hot.id, 'pick.won_too', { pickId: `p${i}` });
  }
  act(hot.id, 'purchase', { amount: 4.99 });
  const e = engagementOf(repo, hot);
  assert.equal(e.level, 'hot');
  assert.ok(e.score >= 70 && e.parts.betting > e.parts.attention && e.parts.buying === 15);
  assert.equal(e.wonToo, 6);

  const cold = user('cold', 20);
  act(cold.id, 'user.tap', {});
  act(cold.id, 'user.command', { command: '/stats' });
  act(cold.id, 'pick.vote', { pickId: 'x', vote: 'dislike' });
  assert.equal(engagementOf(repo, cold).level, 'dormant', 'a few taps are under the cold line');
  for (let i = 0; i < 4; i++) act(cold.id, 'pick.vote', { pickId: `c${i}`, vote: 'like' });
  assert.equal(engagementOf(repo, cold).level, 'cold');

  const fresh = user('fresh', 1);
  assert.equal(engagementOf(repo, fresh).level, 'new');
  assert.deepEqual(engagementBoard(repo).map((x) => x.sub.username), ['hot', 'cold', 'fresh'], 'most engaged first');
});

test('engagement: old activity fades (half every 7 days) and silence makes a member dormant', () => {
  const { repo, user, act } = setup();
  const u = user('u', 40);
  for (let i = 0; i < 10; i++) act(u.id, 'pick.won_too', { pickId: `p${i}` }, 21);
  act(u.id, 'user.tap', {}, 21);
  const e = engagementOf(repo, u);
  // 10 × 6 points three half-lives ago = 7.5 points now.
  assert.ok(e.parts.betting >= 7 && e.parts.betting <= 8);
  assert.equal(e.level, 'dormant');
  assert.equal(e.idleDays, 21);
  assert.ok(e.trend < 0, 'cooling down');
  assert.ok(engagementOf(repo, u, Date.now() - 20 * DAY).score > e.score, 'it was higher right after the activity');
});

test('engagement: "I won too!" is counted once per member and pick', () => {
  const { repo, user } = setup();
  const u = user('u', 10);
  assert.equal(repo.hasEvent(u.id, 'pick.won_too', 'pickId', 'abc'), false);
  repo.logEvent(u.id, 'pick.won_too', { pickId: 'abc' });
  assert.equal(repo.hasEvent(u.id, 'pick.won_too', 'pickId', 'abc'), true);
  assert.equal(repo.hasEvent(u.id, 'pick.won_too', 'pickId', 'other'), false);
});

test('ops: the daily report is sent once per day after 08:00 UTC; a stuck paid pick alerts owners once', async () => {
  const { Ops } = await import('../src/core/ops.js');
  const { AdminStats } = await import('../src/core/adminStats.js');
  const db = openDb(':memory:');
  const repo = new Repo(db);
  const sent: string[] = [];
  const ops = new Ops(repo, new AdminStats(db), async (h) => void sent.push(h));
  const u = repo.upsertSubscriber('1', 'ana');
  repo.setLanguage(u.id, 'en');
  await ops.tick(new Date('2026-12-07T07:30:00Z'));
  assert.equal(sent.length, 0, 'not before 08:00 UTC');
  await ops.tick(new Date('2026-12-07T08:05:00Z'));
  await ops.tick(new Date('2026-12-07T12:00:00Z'));
  assert.equal(sent.length, 1);
  assert.ok(sent[0]!.includes('DAILY REPORT') && sent[0]!.includes('Nothing needs your attention'));

  const now = new Date('2026-12-07T13:00:00Z');
  repo.addJob('deliver', u.id, { productId: 'stake10', since: now.getTime() - 25 * 60_000 }, now);
  await ops.tick(now);
  await ops.tick(new Date(now.getTime() + 10 * 60_000));
  assert.equal(sent.filter((s) => s.includes('not delivered yet')).length, 1, 'one alert per purchase');
  assert.ok(sent[1]!.includes('@ana') && sent[1]!.includes('stake10'));
});
