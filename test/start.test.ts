import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { Repo } from '../src/db/repo.js';
import { AdminStats } from '../src/core/adminStats.js';
import { Publisher, type Sender } from '../src/core/publisher.js';
import { createTelegramBot } from '../src/telegram/bot.js';

const MEMBER = 222;
const noop = async () => 0;
const placeholder: Sender = { sendPick: noop, sendResult: noop, sendSummary: noop, sendOffer: noop, sendImage: noop, sendPlans: noop, sendShareable: noop, sendText: noop };

/** The real bot, with every Telegram API call recorded instead of sent. */
function setup() {
  const db = openDb(':memory:');
  const repo = new Repo(db);
  const engine = { name: 'fake', getLatestBatch: async () => null, getPick: async () => null, getOpenPicks: async () => [] } as any;
  const publisher = new Publisher(repo, engine, placeholder, { minOdds: 1.4, picksPerBatch: 3, minLeadMinutes: 30, summaryMinRun: 99, summaryWindow: 18 });
  const { bot } = createTelegramBot({
    token: '1:test',
    stats: new AdminStats(db),
    runtime: { engine: 'fake', payments: 'simulated', simulation: false, dbPath: ':memory:', startedAt: 0 },
    simulation: false,
    repo,
    publisher,
    engine,
    metrikaUrl: 'https://example.com',
  });
  bot.botInfo = { id: 1, is_bot: true, first_name: 'Metrika', username: 'Metrika_Test_Bot', can_join_groups: false, can_read_all_group_messages: false, supports_inline_queries: false, can_connect_to_business: false, has_main_web_app: false } as any;
  const calls: Array<{ method: string; payload: any }> = [];
  let id = 100;
  bot.api.config.use(async (_prev, method, payload: any) => {
    calls.push({ method, payload });
    const message = { message_id: ++id, chat: { id: payload.chat_id ?? MEMBER, type: 'private' }, date: 0 };
    if (method === 'sendAnimation') return { ok: true, result: { ...message, caption: payload.caption, animation: { file_id: 'CLIP_ID' } } } as any;
    if (method.startsWith('send')) return { ok: true, result: { ...message, text: payload.text } } as any;
    return { ok: true, result: true } as any;
  });
  const from = { id: MEMBER, is_bot: false, first_name: 'Ana', language_code: 'es' };
  const chat = { id: MEMBER, type: 'private' as const, first_name: 'Ana' };
  let u = 0;
  const start = () =>
    bot.handleUpdate({ update_id: ++u, message: { message_id: ++id, date: 0, chat, from, text: '/start', entities: [{ type: 'bot_command', offset: 0, length: 6 }] } } as any);
  const tap = (data: string, message: object) => bot.handleUpdate({ update_id: ++u, callback_query: { id: String(++id), from, chat_instance: 'x', data, message: { date: 0, chat, ...message } } } as any);
  return { repo, calls, start, tap };
}

test('start: the first /start plays the intro clip with the language buttons; later ones get text only', async () => {
  const { repo, calls, start } = setup();
  await start();
  const clip = calls.find((c) => c.method === 'sendAnimation');
  assert.ok(clip, 'the intro clip is sent');
  assert.match(clip.payload.caption, /Choose your language · Elige tu idioma/);
  assert.equal(clip.payload.reply_markup.inline_keyboard.flat().length, 4, 'the four language buttons under the clip');
  assert.equal(repo.getMedia('intro-clip:es:Metrika_Test_Bot'), 'CLIP_ID', 'the Spanish clip for a Spanish app, uploaded once, then reused by this bot');
  assert.equal(repo.getSubscriber(String(MEMBER))!.bot, 'metrika_test_bot', 'the member keeps the bot they started');

  calls.length = 0;
  await start();
  assert.ok(!calls.some((c) => c.method === 'sendAnimation'), 'the clip is never shown twice');
  assert.ok(calls.some((c) => c.method === 'sendMessage' && /Choose your language/.test(c.payload.text)));
});

test('start: choosing a language under the clip edits its caption and carries on to the welcome', async () => {
  const { calls, start, tap } = setup();
  await start();
  calls.length = 0;
  await tap('lang:es', { message_id: 101, caption: '👋 Welcome to Metrika Picks!', animation: { file_id: 'CLIP_ID' } });
  assert.ok(calls.some((c) => c.method === 'editMessageCaption' && /Idioma/.test(c.payload.caption)), 'the caption says the language chosen');
  assert.ok(!calls.some((c) => c.method === 'editMessageText'), 'no text edit on a clip (Telegram refuses it)');
  assert.ok(calls.some((c) => c.method === 'sendMessage'), 'the flow goes on (country question, then the welcome)');
});

test('start: an imported member sees the clip on their first /start and keeps the bot they came from', async () => {
  const { repo, calls, start } = setup();
  repo.importMembers([{ externalId: String(MEMBER), username: null, firstName: 'Ana', lastName: null, joinedAt: '2025-01-01 10:00:00', lastSeenAt: null }], 'einstein', 'einstein_test_bot');
  await start();
  assert.ok(calls.some((c) => c.method === 'sendAnimation'), 'their first /start here');
  const m = repo.getSubscriber(String(MEMBER))!;
  assert.equal(m.bot, 'einstein_test_bot');
  assert.equal(m.source, 'einstein');
  assert.ok(repo.hasEventType(m.id, 'user.joined'));
});

test('start: "Cambia tu idioma" under the promo shows the language choice', async () => {
  const { calls, tap } = setup();
  await tap('act:lang', { message_id: 101, caption: 'promo', animation: { file_id: 'CLIP_ID' } });
  const picker = calls.find((c) => c.method === 'sendMessage');
  assert.ok(picker && /Elige tu idioma/.test(picker.payload.text));
  assert.equal(picker.payload.reply_markup.inline_keyboard.flat().length, 4);
});
