import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { Repo } from '../src/db/repo.js';
import { memberImportHandler } from '../src/import.js';

const TOKEN = 'secret-token';

function setup() {
  const repo = new Repo(openDb(':memory:'));
  const handler = memberImportHandler(TOKEN, repo);
  const post = (body: unknown, auth = `Bearer ${TOKEN}`) => handler(Buffer.from(JSON.stringify(body)), { authorization: auth });
  return { repo, post };
}

const row = (id: string, extra: Record<string, string> = {}) => ({
  telegram_user_id: id,
  first_name: 'Ana',
  last_name: '',
  username: '',
  subscribed_at: '2026-11-01 09:00:00',
  last_interaction: '2026-11-02 09:00:00',
  ...extra,
});

test('member import refuses requests without the right token', async () => {
  const { post } = setup();
  assert.equal((await post({ source: 'einstein', bot: 'Einstein_Test_Bot', members: [row('1')] }, 'Bearer wrong')).status, 401);
});

test('imported members get no language, so nothing is sent to them', async () => {
  const { repo, post } = setup();
  const out = await post({ source: 'einstein', bot: 'Einstein_Test_Bot', members: [row('1000000001'), row('1000000002', { username: '@ana_test' }), row('not-an-id')] });
  assert.equal(out.status, 200);
  assert.deepEqual(out.body, { bot: 'einstein_test_bot', received: 3, added: 2, existing: 0, invalid: 1 });
  const m = repo.getSubscriber('1000000002')!;
  assert.equal(m.language, null);
  assert.equal(m.username, 'ana_test');
  assert.equal(m.source, 'einstein');
  assert.equal(m.bot, 'einstein_test_bot'); // the bot they started, the only one that can message them
  assert.equal(m.created_at, '2026-11-01 09:00:00');
  assert.equal(repo.activeSubscribers().length, 0); // picks, broadcasts and recaps go only to members with a language
});

test('member import never adds anyone twice and leaves existing members as they are', async () => {
  const { repo, post } = setup();
  const existing = repo.upsertSubscriber('111', 'owner');
  repo.setLanguage(existing.id, "es");
  await post({ source: 'einstein', bot: 'Einstein_Test_Bot', members: [row('222')] });
  const again = await post({ source: 'einstein', bot: 'Einstein_Test_Bot', members: [row('111'), row('222'), row('333')] });
  assert.deepEqual(again.body, { bot: 'einstein_test_bot', received: 3, added: 1, existing: 2, invalid: 0 });
  assert.equal(repo.getSubscriber('111')!.username, 'owner');
  assert.equal(repo.getSubscriber('111')!.source, null);
  assert.equal(repo.getSubscriber('111')!.bot, null);
});

test('member import rejects a bad source, a missing bot and oversized batches', async () => {
  const { post } = setup();
  assert.equal((await post({ source: 'einstein', members: [] })).status, 400); // which bot they started is required
  assert.equal((await post({ source: 'Einstein Bot!', members: [] })).status, 400);
  assert.equal((await post({ source: 'einstein', bot: 'Einstein_Test_Bot', members: Array.from({ length: 10_001 }, (_, i) => row(String(i + 1))) })).status, 413);
});

test('the bot label is set once: a later bot never overwrites it', () => {
  const { repo } = setup();
  repo.importMembers([{ externalId: '555', username: null, firstName: 'Ana', lastName: null, joinedAt: null, lastSeenAt: null }], 'einstein', 'einstein_test_bot');
  const m = repo.getSubscriber('555')!;
  repo.setBot(m.id, 'Other_Bot');
  assert.equal(repo.getSubscriber('555')!.bot, 'einstein_test_bot');
  const fresh = repo.upsertSubscriber('666', null);
  repo.setBot(fresh.id, 'Metrika_Bot');
  assert.equal(repo.getSubscriber('666')!.bot, 'metrika_bot');
});
