import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { Repo } from '../src/db/repo.js';
import { AdminStats } from '../src/core/adminStats.js';
import { Publisher, type Sender } from '../src/core/publisher.js';
import { ownerApi } from '../src/ownerApi.js';
import { goHandler, trackKeyboard, trackedUrl } from '../src/links.js';

const TOKEN = 'secret-token';
const noop = async () => 0;
const sender: Sender = { sendPick: noop, sendResult: noop, sendSummary: noop, sendOffer: noop, sendImage: noop, sendPlans: noop, sendShareable: noop, sendText: noop };

function setup() {
  const db = openDb(':memory:');
  const repo = new Repo(db);
  const engine = { name: 'fake', getLatestBatch: async () => null, getPick: async () => null, getOpenPicks: async () => [] } as any;
  const publisher = new Publisher(repo, engine, sender, { minOdds: 1.4, picksPerBatch: 2, randomPerMember: true, minLeadMinutes: 30, summaryMinRun: 99, summaryWindow: 18, groupSize: 5000 });
  const api = ownerApi(TOKEN, { repo, stats: new AdminStats(db), publisher, activation: () => undefined, botUsername: () => 'x_bot' });
  const get = async (path: string, auth = `Bearer ${TOKEN}`) => api.reads[path.split('?')[0]!]!(new URL(`http://x${path}`), { authorization: auth });
  const post = (path: string, body: unknown, auth = `Bearer ${TOKEN}`) => api.writes[path]!(Buffer.from(JSON.stringify(body)), { authorization: auth });
  const member = (id: string) => {
    const s = repo.upsertSubscriber(id, 'secret_username');
    repo.setLanguage(s.id, 'es');
    return s.id;
  };
  return { repo, api, get, post, member };
}

test('owner API: every route needs the token', async () => {
  const { api, get, post } = setup();
  for (const path of Object.keys(api.reads)) assert.equal((await get(path, 'Bearer wrong')).status, 401, path);
  assert.equal((await post('/owner/switch', { name: 'sales', paused: true }, 'Bearer wrong')).status, 401);
});

test('owner API: funnel, activity, groups, wave, overview and system answer with numbers only', async () => {
  const { repo, get, member } = setup();
  const a = member('5550001');
  repo.logEvent(a, 'user.tap', { data: 'pick:like:p1' });
  repo.logEvent(null, 'system.broadcast', { kind: 'picks', members: 10, sent: 20, failed: 0, seconds: 3 });
  const funnel = (await get('/owner/funnel')).body as any;
  assert.equal(funnel.stages[1], 1);
  assert.equal(funnel.stageNames.length, 11);
  const activity = (await get('/owner/activity?hours=2')).body as any;
  assert.equal(activity.hours, 2);
  assert.equal(activity.interacted, 1);
  assert.deepEqual((await get('/owner/groups')).body && ((await get('/owner/groups')).body as any).groupSize, 5000);
  const wave = (await get('/owner/wave')).body as any;
  assert.equal(wave.running, false);
  assert.equal(wave.bot, 'x_bot');
  const overview = (await get('/owner/overview')).body as any;
  assert.equal(overview.users.active, 1);
  assert.deepEqual(overview.switches, { salesPaused: false, picksPaused: false });
  const system = (await get('/owner/system')).body as any;
  assert.equal(system.runs[0].data.sent, 20);
  // Nothing personal leaves the bot.
  const all = JSON.stringify([funnel, activity, wave, overview, system]);
  assert.ok(!all.includes('5550001') && !all.includes('secret_username'));
});

test('owner API: the pause switches, and nothing else can be changed', async () => {
  const { repo, post } = setup();
  assert.deepEqual((await post('/owner/switch', { name: 'sales', paused: true })).body, { switches: { salesPaused: true, picksPaused: false } });
  assert.equal(repo.flag('sales_paused'), true);
  assert.deepEqual((await post('/owner/switch', { name: 'sales', paused: false })).body, { switches: { salesPaused: false, picksPaused: false } });
  assert.equal((await post('/owner/switch', { name: 'everything', paused: true })).status, 400);
});

test('links: a tap through /go is recorded for the member and sent on; unsigned links go nowhere', async () => {
  const { repo, member } = setup();
  const id = member('1');
  const base = 'https://go.example';
  const metrika = 'https://www.metrika.tips/dashboard?utm_source=telegram&utm_content=pick_operator';
  // Only metrika.tips links are changed; payment and share links are never touched.
  assert.equal(trackedUrl(base, TOKEN, id, 'https://pay.kunfupay.com/checkout/1'), 'https://pay.kunfupay.com/checkout/1');
  assert.equal(trackedUrl('', TOKEN, id, metrika), metrika, 'off without an address');
  const kb = trackKeyboard(base, TOKEN, id, { inline_keyboard: [[{ text: 'Bet', url: metrika }], [{ text: 'In', callback_data: 'pick:like:p1' }]] }, 'p1');
  const tracked = kb.inline_keyboard[0]![0]!.url!;
  assert.ok(tracked.startsWith('https://go.example/go?'));
  assert.equal(kb.inline_keyboard[1]![0]!.callback_data, 'pick:like:p1');

  const go = goHandler(TOKEN, repo);
  const out = await go(new URL(tracked), {});
  assert.equal(out.redirect, metrika);
  const click = repo.userEvents(id).find((e) => e.type === 'link.click')!;
  assert.deepEqual(JSON.parse(click.data), { kind: 'pick_operator', pickId: 'p1', stage: null });
  assert.equal(repo.hasBet(id), true, 'a tap on the bookmaker button shows they bet');
  assert.equal(repo.activity(new Date(Date.now() - 3600_000)).links[0]!.kind, 'pick_operator');

  // Changing the destination breaks the signature: no redirect, nothing recorded.
  const forged = new URL(tracked);
  forged.searchParams.set('u', 'https://evil.example');
  const bad = await go(forged, {});
  assert.equal(bad.status, 404);
  assert.equal(bad.redirect, undefined);
});

test('owner API: sources counts members by campaign tag, numbers only', async () => {
  const { repo, get, member } = setup();
  const a = member('5550001');
  repo.setSource(a, 'vb_pronos_c');
  repo.logEvent(a, 'user.joined', { payload: 'vb_pronos_c' });
  const b = repo.upsertSubscriber('5550002', 'secret_username').id; // started, never chose a language, then blocked
  repo.setSource(b, 'vb_pronos_c');
  repo.logEvent(b, 'user.joined', { payload: 'vb_pronos_c' });
  repo.setBlocked(b);
  const c = member('5550003'); // imported before, first start through the link
  repo.setSource(c, 'manychat');
  repo.logEvent(c, 'user.joined', { payload: 'vb_acceso_h' });
  const d = member('5550004'); // already a member, opened the bot again through the link (twice)
  repo.logEvent(d, 'user.joined', { payload: '' });
  repo.logEvent(d, 'user.command', { command: 'start', args: 'vb_pronos_c' });
  repo.logEvent(d, 'user.command', { command: 'start', args: 'vb_pronos_c' });
  const e = member('5550005'); // another campaign: left out by the prefix (the _ is not a wildcard)
  repo.logEvent(e, 'user.joined', { payload: 'vbXother' });
  const r = (await get('/owner/sources?prefix=vb_')).body as any;
  assert.deepEqual(r.sources, [
    { tag: 'vb_pronos_c', started: 2, brandNew: 2, language: 1, blocked: 1, cameBack: 0, returning: 1 },
    { tag: 'vb_acceso_h', started: 1, brandNew: 0, language: 1, blocked: 0, cameBack: 0, returning: 0 },
  ]);
  assert.ok(!JSON.stringify(r).includes('555000') && !JSON.stringify(r).includes('secret_username'));
});

test('owner API: sales shows what a buyer was sent, without who they are', async () => {
  const { repo, get, member } = setup();
  const a = member('5550001');
  const offer = repo.createOffer({ product_id: 'stake10', price: 19.99, currency: 'EUR', cap: 50, deadline: new Date(Date.now() + 3600_000).toISOString(), reason: 'after_win' });
  repo.logEvent(a, 'user.message', { text: 'my private words' });
  repo.logEvent(a, 'user.tap', { data: 'interest:1:yes' });
  repo.insertPurchase({ offerId: offer.id, subscriberId: a, provider: 'kunfupay', paymentRef: 'pay_secret', amount: 19.99, currency: 'EUR' });
  repo.insertPurchase({ offerId: offer.id, subscriberId: member('5550002'), provider: 'simulated', paymentRef: null, amount: 19.99, currency: 'EUR' });
  // What the buyer thought of it: written for the owners, so the report shows it.
  const fb = repo.askFeedback(a, 1, 'stake10', 'lost')!;
  repo.rateFeedback(fb, a, 2);
  repo.writeFeedback(fb, a, 'too late in the day');
  const r = (await get('/owner/sales')).body as any;
  assert.equal(r.sales.length, 1, 'simulated purchases are left out');
  assert.deepEqual(r.feedback, { asked: 1, rated: 1, written: 1, average: 2 });
  assert.deepEqual([r.sales[0].feedback[0].stars, r.sales[0].feedback[0].text, r.sales[0].feedback[0].result], [2, 'too late in the day', 'lost']);
  assert.equal(r.sales[0].product, 'stake10');
  assert.equal(r.sales[0].amount, 19.99);
  assert.ok(r.sales[0].eventsBefore.some((e: any) => e.type === 'user.tap' && e.data.data === 'interest:1:yes'));
  const all = JSON.stringify(r);
  assert.ok(!all.includes('5550001') && !all.includes('secret_username') && !all.includes('private words') && !all.includes('pay_secret'));
  assert.equal((await get('/owner/funnel-history?days=7')).status, 200);
});
