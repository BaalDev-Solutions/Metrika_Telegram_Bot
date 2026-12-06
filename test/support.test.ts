import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Bot } from 'grammy';
import { openDb } from '../src/db/index.js';
import { Repo } from '../src/db/repo.js';
import { config } from '../src/config.js';
import { registerSupport } from '../src/telegram/support.js';

const OWNER = 111;
const MEMBER = 222;

/** A bot whose Telegram API calls are recorded instead of sent. */
function setup() {
  config.adminIds.splice(0, config.adminIds.length, OWNER);
  const repo = new Repo(openDb(':memory:'));
  const bot = new Bot('1:test', { botInfo: { id: 1, is_bot: true, first_name: 'T', username: 't_bot', can_join_groups: false, can_read_all_group_messages: false, supports_inline_queries: false, can_connect_to_business: false, has_main_web_app: false } as any });
  const sent: Array<{ method: string; chat?: unknown; text?: string }> = [];
  bot.api.config.use(async (_prev, method, payload: any) => {
    sent.push({ method, chat: payload.chat_id, text: payload.text });
    return { ok: true, result: method === 'sendMessage' ? { message_id: sent.length, chat: { id: payload.chat_id }, date: 0, text: payload.text } : true } as any;
  });
  registerSupport(bot, repo);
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
