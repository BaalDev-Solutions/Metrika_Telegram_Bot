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
  const { bot, welcomeOwed } = createTelegramBot({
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
  /** `slow.on = 'sendMessage'` makes calls of that method wait for `slow.release()`. */
  const slow: { on?: string; release: () => void; gate: Promise<void> } = { release: () => undefined, gate: Promise.resolve() };
  slow.gate = new Promise<void>((r) => (slow.release = r));
  /** `fail.when` makes Telegram refuse a call: it returns the reason, as Telegram words it. */
  const fail: { when?: (method: string, payload: any) => string | undefined } = {};
  bot.api.config.use(async (_prev, method, payload: any) => {
    if (slow.on === method) await slow.gate;
    calls.push({ method, payload });
    const refused = fail.when?.(method, payload);
    if (refused) return { ok: false, error_code: 400, description: refused } as any;
    const message = { message_id: ++id, chat: { id: payload.chat_id ?? MEMBER, type: 'private' }, date: 0 };
    if (method === 'sendAnimation') return { ok: true, result: { ...message, caption: payload.caption, animation: { file_id: 'CLIP_ID' } } } as any;
    if (method.startsWith('send')) return { ok: true, result: { ...message, text: payload.text } } as any;
    return { ok: true, result: true } as any;
  });
  const from = { id: MEMBER, is_bot: false, first_name: 'Ana', language_code: 'es' };
  const chat = { id: MEMBER, type: 'private' as const, first_name: 'Ana' };
  let u = 0;
  const start = (payload = '') =>
    bot.handleUpdate({ update_id: ++u, message: { message_id: ++id, date: 0, chat, from, text: payload ? `/start ${payload}` : '/start', entities: [{ type: 'bot_command', offset: 0, length: 6 }] } } as any);
  const say = (text: string) => bot.handleUpdate({ update_id: ++u, message: { message_id: ++id, date: 0, chat, from, text } } as any);
  const tap = (data: string, message: object) => bot.handleUpdate({ update_id: ++u, callback_query: { id: String(++id), from, chat_instance: 'x', data, message: { date: 0, chat, ...message } } } as any);
  return { repo, calls, start, tap, say, welcomeOwed, slow, fail };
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

test('start: the welcome and first pick come right after the language, before the country question', async () => {
  const { repo, calls, start, tap } = setup();
  await start();
  calls.length = 0;
  await tap('lang:es', { message_id: 101, caption: 'welcome', animation: { file_id: 'CLIP_ID' } });
  const texts = calls.filter((c) => c.method === 'sendMessage').map((c) => String(c.payload.text));
  const welcome = texts.findIndex((t) => t.includes('BIENVENIDO A METRIKA'));
  const country = texts.findIndex((t) => t.includes('de dónde eres'));
  assert.ok(welcome >= 0, 'the welcome is sent without waiting for anything');
  assert.ok(country > welcome, 'the country question comes after it');
  assert.ok(repo.hasEventType(repo.getSubscriber(String(MEMBER))!.id, 'user.welcomed'));

  // A second tap on the language does not ask the country again, nor welcome again.
  calls.length = 0;
  await tap('lang:es', { message_id: 101, caption: '✅ Idioma', animation: { file_id: 'CLIP_ID' } });
  const again = calls.filter((c) => c.method === 'sendMessage').map((c) => String(c.payload.text));
  assert.ok(!again.some((t) => t.includes('de dónde eres')), 'not asked twice');
  assert.ok(!again.some((t) => t.includes('BIENVENIDO')), 'not welcomed twice');
});

test('start: the country question has four regions and no way to skip; a region is saved and the country still asked', async () => {
  const { repo, calls, start, tap, say } = setup();
  await start();
  calls.length = 0;
  await tap('lang:es', { message_id: 101, caption: 'welcome', animation: { file_id: 'CLIP_ID' } });
  const q = calls.find((c) => c.method === 'sendMessage' && String(c.payload.text).includes('de dónde eres'))!;
  assert.ok(String(q.payload.text).includes('Escribe el nombre de tu país aquí abajo') && String(q.payload.text).includes('👇'));
  const rows = q.payload.reply_markup.inline_keyboard;
  assert.deepEqual(rows.map((r: any[]) => r.map((b) => b.callback_data)), [['country:r:eu', 'country:r:latam'], ['country:r:usa', 'country:r:africa']]);
  assert.ok(!rows.flat().some((b: any) => b.callback_data === 'country:skip'), 'no "Ahora no"');

  calls.length = 0;
  await tap('country:r:latam', { message_id: 202, text: 'q' });
  const m = repo.getSubscriber(String(MEMBER))!;
  assert.equal(m.region, 'latam');
  assert.equal(m.awaiting, 'country', 'the country is still expected');
  assert.equal(calls.filter((c) => c.method.startsWith('send')).length, 0, 'no new message: the question itself changes');
  const edit = calls.find((c) => c.method === 'editMessageText')!;
  assert.ok(String(edit.payload.text).includes('Latam') && String(edit.payload.text).includes('Escribe el nombre de tu país'));
  assert.equal(edit.payload.reply_markup, undefined, 'the buttons are gone');

  await say('Colombia');
  assert.equal(repo.getSubscriber(String(MEMBER))!.country, 'Colombia');
  // With a region known, the question is not asked again on a later language tap.
  calls.length = 0;
  await tap('lang:es', { message_id: 101, caption: 'x', animation: { file_id: 'CLIP_ID' } });
  assert.ok(!calls.some((c) => c.method === 'sendMessage' && String(c.payload.text).includes('de dónde eres')));
});

test('start: a member who writes instead of answering the country question gets an answer, not a saved country', async () => {
  const { repo, calls, start, tap, say } = setup();
  await start();
  await tap('lang:es', { message_id: 101, caption: 'welcome', animation: { file_id: 'CLIP_ID' } });
  calls.length = 0;
  await say('Dame un pronóstico para hoy cuota 1,50 o más');
  const m = repo.getSubscriber(String(MEMBER))!;
  assert.equal(m.country ?? null, null, 'that is not a country');
  // The bot does not chat: it says so and points to Metrika's AI, with its clip and one button.
  const reply = calls.find((c) => c.method === 'sendAnimation')!;
  assert.ok(reply, 'the Metrika clip is sent');
  assert.ok(String(reply.payload.caption).includes('Aquí no respondo a mensajes') && String(reply.payload.caption).includes('metrika.tips'));
  assert.ok(!String(reply.payload.caption).includes('/support'), 'exactly the owner\'s message, nothing added');
  const button = reply.payload.reply_markup.inline_keyboard[0][0];
  assert.equal(button.text, '🚀 IR A METRIKA');
  assert.ok(String(button.url).startsWith('https://www.metrika.tips/') && String(button.url).includes('utm_content=chat_reply'));
  assert.equal(repo.getMedia('ai-clip:es:Metrika_Test_Bot'), 'CLIP_ID');
  // Again within 30 seconds: no second reply. Later the same day: the short text, not the clip again.
  calls.length = 0;
  await say('hola?');
  assert.equal(calls.filter((c) => c.method.startsWith('send')).length, 0);
  (repo as any).db.exec(`UPDATE events SET created_at = datetime('now', '-10 minutes') WHERE type IN ('reply.free_text', 'reply.metrika')`);
  await say('hola?');
  assert.ok(!calls.some((c) => c.method === 'sendAnimation'), 'the clip only once a day');
  assert.ok(calls.some((c) => c.method === 'sendMessage' && String(c.payload.text).includes('metrika.tips')));
  // A real country is still saved.
  await tap('lang:es', { message_id: 101, caption: 'x', animation: { file_id: 'CLIP_ID' } });
  repo.setAwaiting(m.id, 'country');
  await say('España');
  assert.equal(repo.getSubscriber(String(MEMBER))!.country, 'España');
});

test('start: a welcome that was cut short is sent once, and not to imported members', async () => {
  const { repo, calls, welcomeOwed } = setup();
  const cut = repo.upsertSubscriber('333', null);
  repo.setLanguage(cut.id, 'es');
  repo.logEvent(cut.id, 'user.language', { language: 'es' });
  repo.importMembers([{ externalId: '444', username: null, firstName: 'A', lastName: null, joinedAt: null, lastSeenAt: null }], 'einstein', 'x_bot');
  const imported = repo.getSubscriber('444')!;
  repo.setActivated(imported.id);
  repo.setLanguage(imported.id, 'es');
  repo.logEvent(imported.id, 'user.language', { language: 'es' });
  assert.equal(await welcomeOwed(), 1);
  assert.ok(calls.some((c) => c.method === 'sendMessage' && c.payload.chat_id === 333 && String(c.payload.text).includes('BIENVENIDO')));
  assert.ok(!calls.some((c) => c.payload.chat_id === 444));
  assert.equal(await welcomeOwed(), 0, 'only once');
});

test('taps: a slow tap shows "Cargando…", and another tap by the same member meanwhile is refused', async () => {
  const { repo, calls, start, tap, slow } = setup();
  await start();
  calls.length = 0;
  const clip = { message_id: 101, caption: 'welcome', animation: { file_id: 'CLIP_ID' } };
  slow.on = 'editMessageCaption'; // the language tap gets stuck on its first call to Telegram
  const first = tap('lang:es', clip);
  await new Promise((r) => setTimeout(r, 700));
  const answers = () => calls.filter((c) => c.method === 'answerCallbackQuery').map((c) => String(c.payload.text ?? ''));
  assert.deepEqual(answers(), ['⏳ Cargando…'], 'after half a second the member is told it is loading');
  await tap('lang:en', clip);
  assert.match(answers()[1]!, /Un momento/, 'the second tap is refused with a notice');
  slow.release();
  await first;
  assert.equal(repo.getSubscriber(String(MEMBER))!.language, 'es', 'the refused tap changed nothing');
  assert.equal(answers().length, 2, 'a tap is answered once only');
  // Once it is done, the member can tap again.
  calls.length = 0;
  await tap('act:lang', clip);
  assert.ok(calls.some((c) => c.method === 'sendMessage'), 'free again');
  assert.deepEqual(answers(), [''], 'a quick tap gets no loading notice');
});

test('summary link: the bot points at the pick, and tells it in a few lines when the member no longer has that post', async () => {
  const { repo, calls, start, fail } = setup();
  const sub = repo.upsertSubscriber(String(MEMBER), 'ana');
  repo.setLanguage(sub.id, 'es');
  const pick = {
    id: 'pk1', sport: 'football', league: 'Serbia SuperLiga', market: 'Total de goles', selection: 'Over 2.5', homeTeam: 'Radnički <K>', awayTeam: 'Partizan',
    kickoffAt: new Date(Date.now() + 3_600_000).toISOString(), odds: 1.67, confidence: 66, stakePct: 1, analysis: '', status: 'open' as const,
    operator: { id: 'op', name: 'Op', affiliateUrl: 'https://op.example' },
  };
  const pub = repo.insertPublication(pick, 'b1', 'free', 'all');
  repo.insertDelivery({ publication_id: pub, subscriber_id: sub.id, kind: 'pick', message_id: 555 });
  repo.resolvePublication(pub, 'won', '1-3');

  // The post is there: the bot answers on it.
  await start(`p${pub}`);
  const pointer = calls.find((c) => c.method === 'sendMessage' && c.payload.text === '👆 Este es el pick');
  assert.equal(pointer?.payload.reply_parameters.message_id, 555);

  // The member deleted it (or emptied the chat): Telegram refuses the reply, and the pick is told instead.
  calls.length = 0;
  fail.when = (method, payload) => (method === 'sendMessage' && payload.reply_parameters ? 'Bad Request: message to be replied not found' : undefined);
  await start(`p${pub}`);
  const told = calls.filter((c) => c.method === 'sendMessage' && !c.payload.reply_parameters);
  assert.equal(told.length, 1, 'one message, not an error');
  assert.equal(
    told[0]!.payload.text,
    'Ese mensaje ya no está en este chat. Este era el pick:\n\n✅ <b>Radnički &lt;K&gt; – Partizan</b> · Total de goles: Over 2.5 · Cuota 1.67',
  );

  // A pick they never received: said as before.
  calls.length = 0;
  fail.when = undefined;
  await start('p999');
  assert.ok(calls.some((c) => c.method === 'sendMessage' && c.payload.text === 'Este pick se envió antes de que te unieras.'));
});
