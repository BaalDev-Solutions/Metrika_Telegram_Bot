import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Bot } from 'grammy';
import { openDb } from '../src/db/index.js';
import { Repo } from '../src/db/repo.js';
import { config } from '../src/config.js';
import { registerSupport } from '../src/telegram/support.js';
import { supportFacts, type SupportDrafter } from '../src/core/supportAgent.js';

const OWNER = 111;
const MEMBER = 222;

/** A bot whose Telegram API calls are recorded instead of sent. */
function setup(drafter: SupportDrafter | null = null) {
  config.adminIds.splice(0, config.adminIds.length, OWNER);
  const repo = new Repo(openDb(':memory:'));
  const bot = new Bot('1:test', { botInfo: { id: 1, is_bot: true, first_name: 'T', username: 't_bot', can_join_groups: false, can_read_all_group_messages: false, supports_inline_queries: false, can_connect_to_business: false, has_main_web_app: false } as any });
  const sent: Array<{ method: string; chat?: unknown; text?: string }> = [];
  bot.api.config.use(async (_prev, method, payload: any) => {
    sent.push({ method, chat: payload.chat_id, text: payload.text });
    return { ok: true, result: method === 'sendMessage' ? { message_id: sent.length, chat: { id: payload.chat_id }, date: 0, text: payload.text } : true } as any;
  });
  registerSupport(bot, repo, { drafter });
  let n = 0;
  const from = (id: number) => ({ id, is_bot: false, first_name: id === OWNER ? 'Owner' : 'Ana' });
  const chat = (id: number) => ({ id, type: 'private' as const, first_name: 'x' });
  const message = (id: number, text: string) =>
    bot.handleUpdate({ update_id: ++n, message: { message_id: n, date: 0, chat: chat(id), from: from(id), text, ...(text.startsWith('/') ? { entities: [{ type: 'bot_command', offset: 0, length: text.split(' ')[0]!.length }] } : {}) } } as any);
  const tap = (id: number, data: string) =>
    bot.handleUpdate({ update_id: ++n, callback_query: { id: String(n), from: from(id), chat_instance: 'c', data, message: { message_id: 1, date: 0, chat: chat(id), text: 'x' } } } as any);
  return { repo, sent, message, tap };
}

test('support: member writes a ticket, owners get it, the answer reaches the member', async () => {
  const { repo, sent, message, tap } = setup();
  const member = repo.upsertSubscriber(String(MEMBER), 'ana');
  repo.upsertSubscriber(String(OWNER), 'owner');

  await message(MEMBER, '/support');
  await tap(MEMBER, 'sup:topic:problem');
  assert.equal(repo.getSubscriber(String(MEMBER))!.awaiting, 'support:problem');

  await message(MEMBER, 'The link to Betano does not open');
  const [ticket] = repo.openTickets();
  assert.equal(ticket!.category, 'problem');
  assert.equal(ticket!.text, 'The link to Betano does not open');
  assert.equal(repo.getSubscriber(String(MEMBER))!.awaiting, null);
  assert.ok(sent.some((s) => s.chat === OWNER && s.text?.includes(`New ticket #${ticket!.id}`)), 'the owner is notified');

  await tap(OWNER, `sup:reply:${ticket!.id}`);
  await message(OWNER, 'Fixed, try again please');
  assert.ok(sent.some((s) => s.chat === member.external_id && s.text?.includes('Fixed, try again please')), 'the member gets the answer');
  assert.equal(repo.getTicket(ticket!.id)!.status, 'answered');
  assert.equal(repo.countOpenTickets(), 0);
});

test('support: other text is left alone, and only owners can answer', async () => {
  const { repo, message, tap } = setup();
  repo.upsertSubscriber(String(MEMBER), 'ana');
  await message(MEMBER, 'hello');
  assert.equal(repo.openTickets().length, 0, 'no ticket without /support');

  const id = repo.createTicket({ subscriberId: 1, category: 'other', text: 'x', hasMedia: false });
  await tap(MEMBER, `sup:reply:${id}`);
  await message(MEMBER, 'I am not the owner');
  assert.equal(repo.getTicket(id)!.status, 'open');
});

const tick = () => new Promise((r) => setTimeout(r, 5));

test('support agent: a draft reaches the owner; Send delivers it as written', async () => {
  const seen: string[] = [];
  const drafter: SupportDrafter = {
    draft: async (input) => (seen.push(input.member, input.message), { reply: 'Your STAKE 10 is <b>on its way</b>.', escalate: null }),
  };
  const { repo, sent, message, tap } = setup(drafter);
  const member = repo.upsertSubscriber(String(MEMBER), 'ana');
  repo.upsertSubscriber(String(OWNER), 'owner');

  await message(MEMBER, '/support');
  await tap(MEMBER, 'sup:topic:payment');
  await message(MEMBER, 'I paid and got nothing');
  await tick();
  const [ticket] = repo.openTickets();
  assert.ok(seen[0]!.includes('Paid picks waiting to be delivered'), 'the agent sees the member data');
  assert.equal(seen[1], 'I paid and got nothing');
  assert.equal(repo.getTicket(ticket!.id)!.draft, 'Your STAKE 10 is <b>on its way</b>.');
  assert.ok(sent.some((s) => s.chat === OWNER && s.text?.includes(`Draft for ticket #${ticket!.id}`)));
  assert.ok(!sent.some((s) => s.chat === member.external_id && s.text?.includes('on its way')), 'nothing reaches the member before approval');

  await tap(OWNER, `sup:send:${ticket!.id}`);
  assert.ok(sent.some((s) => s.chat === member.external_id && s.text?.includes('Your STAKE 10 is <b>on its way</b>.')));
  const done = repo.getTicket(ticket!.id)!;
  assert.equal(done.status, 'answered');
  assert.equal(done.answered_by, 'draft');

  await tap(OWNER, `sup:send:${ticket!.id}`);
  assert.equal(sent.filter((s) => s.chat === member.external_id && s.text?.includes('on its way')).length, 1, 'never sent twice');
});

test('support agent: Edit sends the owner\'s version; a failed draft falls back to Reply', async () => {
  let fail = false;
  const drafter: SupportDrafter = { draft: async () => (fail ? null : { reply: 'Draft text', escalate: 'member is angry' }) };
  const { repo, sent, message, tap } = setup(drafter);
  const member = repo.upsertSubscriber(String(MEMBER), 'ana');
  repo.upsertSubscriber(String(OWNER), 'owner');

  await message(MEMBER, '/support');
  await tap(MEMBER, 'sup:topic:problem');
  await message(MEMBER, 'This is a scam');
  await tick();
  const [t1] = repo.openTickets();
  assert.ok(sent.some((s) => s.chat === OWNER && s.text?.includes('Better answered by you: member is angry')));
  await tap(OWNER, `sup:edit:${t1!.id}`);
  await message(OWNER, 'Sorry about that, we are checking it now');
  assert.ok(sent.some((s) => s.chat === member.external_id && s.text?.includes('we are checking it now')));
  assert.equal(repo.getTicket(t1!.id)!.answered_by, 'owner');

  fail = true;
  await message(MEMBER, '/support');
  await tap(MEMBER, 'sup:topic:other');
  await message(MEMBER, 'Hello?');
  await tick();
  assert.ok(sent.some((s) => s.chat === OWNER && s.text?.includes('No draft for ticket')));
});

test('support agent facts: no refunds, guarantee is another pick, real prices', () => {
  const f = supportFacts(3);
  assert.ok(f.includes('There are no refunds'));
  assert.ok(f.includes('free STAKE 10'));
  assert.ok(f.includes('€4.99'));
  assert.ok(f.includes('every 3 friends'));
});
