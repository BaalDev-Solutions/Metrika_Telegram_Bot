import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { Repo } from '../src/db/repo.js';
import { ticketExportHandler } from '../src/export.js';

const TOKEN = 'secret-token';
const OWNER = 111;
const NOW = new Date('2026-12-07T12:00:00Z');

function setup() {
  const db = openDb(':memory:');
  const repo = new Repo(db);
  const member = repo.upsertSubscriber('222', 'ana_tg');
  const owner = repo.upsertSubscriber(String(OWNER), 'owner_tg');
  const old = repo.createTicket({ subscriberId: member.id, category: 'problem', text: 'Old one', hasMedia: false });
  db.prepare(`UPDATE support_tickets SET created_at = '2026-12-01 09:00:00' WHERE id = ?`).run(old);
  repo.createTicket({ subscriberId: member.id, category: 'payment', text: 'I paid and got nothing', hasMedia: true });
  db.prepare(`UPDATE support_tickets SET created_at = '2026-12-07 10:00:00' WHERE id = 2`).run();
  repo.createTicket({ subscriberId: owner.id, category: 'other', text: 'test', hasMedia: false });
  db.prepare(`UPDATE support_tickets SET created_at = '2026-12-07 11:00:00' WHERE id = 3`).run();
  const handler = ticketExportHandler(TOKEN, repo, [OWNER], () => NOW);
  const get = (query = '', auth: string | null = `Bearer ${TOKEN}`) =>
    handler(new URL(`http://x/export/tickets${query}`), auth ? { authorization: auth } : {});
  return { get, repo };
}

test('ticket export refuses requests without the right token', () => {
  const { get, repo } = setup();
  assert.equal(get('', null).status, 401); // no header
  assert.equal(get('', 'Bearer wrong').status, 401);
  assert.equal(get('', TOKEN).status, 401); // the word Bearer is required
  assert.equal(ticketExportHandler('', repo, [])(new URL('http://x/'), { authorization: 'Bearer ' }).status, 401); // no token set = closed
});

test('ticket export gives the last 24 hours by default, without names or Telegram ids', () => {
  const { get } = setup();
  const out = get();
  assert.equal(out.status, 200);
  const body = out.body as { count: number; tickets: Array<Record<string, unknown>> };
  assert.equal(body.count, 2);
  assert.deepEqual(body.tickets.map((t) => t.id), [2, 3]);
  const [member, admin] = body.tickets;
  assert.equal(member.admin, false);
  assert.equal(member.has_media, true);
  assert.equal(member.premium, false);
  assert.equal(member.purchases, 0);
  assert.equal(admin.admin, true);
  const json = JSON.stringify(body);
  assert.ok(!json.includes('ana_tg') && !json.includes('"222"') && !json.includes('external_id'));
});

test('ticket export takes a since date and rejects a bad one', () => {
  const { get } = setup();
  assert.equal((get('?since=2026-11-30').body as { count: number }).count, 3);
  assert.equal(get('?since=yesterday').status, 400);
});
