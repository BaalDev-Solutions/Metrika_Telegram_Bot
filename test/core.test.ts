import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectPicks } from '../src/core/selection.js';
import { computeStats } from '../src/core/stats.js';
import { Publisher, type Sender } from '../src/core/publisher.js';
import { openDb } from '../src/db/index.js';
import { Repo } from '../src/db/repo.js';
import { MockEngine } from '../src/engine/mockEngine.js';
import type { Pick } from '../src/engine/types.js';
import { superoddsCardSvg } from '../src/images/superoddsCard.js';
import { PRODUCTS } from '../src/core/products.js';

const future = new Date(Date.now() + 3 * 3600_000).toISOString();
const mk = (id: string, odds: number, confidence: number, extra: Partial<Pick> = {}): Pick => ({
  id, sport: 'football', league: 'L', market: 'Goals', selection: 'Under 3.5', homeTeam: 'A', awayTeam: 'B',
  kickoffAt: future, odds, confidence, stakePct: 1, analysis: '', status: 'open',
  operator: { id: 'op', name: 'Op', affiliateUrl: 'https://op.example' }, ...extra,
});

test('selection: odds >= 1.40 inclusive, top 3 by confidence', () => {
  const picks = [mk('a', 1.39, 99), mk('b', 1.4, 80), mk('c', 1.9, 70), mk('d', 2, 60), mk('e', 1.5, 90)];
  const out = selectPicks(picks, { minOdds: 1.4, count: 3, minLeadMinutes: 30 });
  assert.deepEqual(out.map((p) => p.id), ['e', 'b', 'c']);
});

test('selection: skips picks kicking off within 30 minutes', () => {
  const soon = new Date(Date.now() + 10 * 60_000).toISOString();
  const out = selectPicks([mk('a', 1.5, 90, { kickoffAt: soon }), mk('b', 1.5, 80)], { minOdds: 1.4, count: 3, minLeadMinutes: 30 });
  assert.deepEqual(out.map((p) => p.id), ['b']);
});

test('selection: ties broken by the random source', () => {
  const picks = [mk('a', 1.5, 70), mk('b', 1.5, 70)];
  const rules = { minOdds: 1.4, count: 1, minLeadMinutes: 0 };
  const seq = (vals: number[]) => () => vals.shift()!;
  assert.equal(selectPicks(picks, rules, Date.now(), seq([0.9, 0.1]))[0]!.id, 'b');
  assert.equal(selectPicks(picks, rules, Date.now(), seq([0.1, 0.9]))[0]!.id, 'a');
});

test('stats: draws excluded, draws do not break the run, loss resets', () => {
  const s = (status: 'won' | 'lost' | 'void') => ({ status });
  const st = computeStats([s('won'), s('void'), s('won'), s('lost'), s('won')]); // newest first
  assert.equal(st.wins, 3);
  assert.equal(st.total, 4);
  assert.equal(st.draws, 1);
  assert.equal(st.rate, 75);
  assert.equal(st.run, 2);
});

test('publisher: publish once, reply to each pick post, summary after run of 4', async () => {
  const repo = new Repo(openDb(':memory:'));
  const engine = new MockEngine();
  const log: string[] = [];
  let id = 100;
  const sender: Sender = {
    sendPick: async (sub, pick) => (log.push(`pick ${sub.external_id} ${pick.id}`), ++id),
    sendResult: async (sub, replyTo, _pick, status) => (log.push(`result ${sub.external_id} ${status} ->${replyTo}`), ++id),
    sendSummary: async (sub, _w, stats) => (log.push(`summary ${sub.external_id} ${stats.wins}/${stats.total}`), ++id),
    sendShareable: async () => ++id,
    sendOffer: async (sub) => (log.push(`offer ${sub.external_id}`), ++id),
    sendImage: async () => 0,
    sendPlans: async (sub: any, view: any) => (log.push(`plans ${view.reason} active=${!!view.activeUntil}`), ++id),
    sendText: async (sub) => (log.push(`text ${sub.external_id}`), ++id),
  };
  const publisher = new Publisher(repo, engine, sender, {
    minOdds: 1.4, picksPerBatch: 3, minLeadMinutes: 30, summaryMinRun: 4, summaryWindow: 18,
  });
  const sub = repo.upsertSubscriber('42', 'tester');
  repo.setLanguage(sub.id, 'en');

  const picks: Pick[] = [];
  for (let b = 0; b < 2; b++) {
    engine.generateBatch(10);
    const report = await publisher.publishLatest();
    assert.ok(report.selected.length > 0);
    assert.ok(report.selected.every((p) => p.odds >= 1.4));
    picks.push(...report.selected);
    assert.equal((await publisher.publishLatest()).skipped, 'batch already published');
  }

  const statuses = ['won', 'void', 'won', 'won', 'won'] as const;
  for (let i = 0; i < statuses.length; i++) {
    const out = await publisher.resolve({ pickId: picks[i]!.id, status: statuses[i]! });
    assert.equal(out?.replies, 1);
    assert.equal(out?.summarySent, i === statuses.length - 1, `summary only at run 4 (i=${i})`);
  }
  assert.equal(await publisher.resolve({ pickId: picks[0]!.id, status: 'lost' }), null, 'already resolved');
  assert.ok(log.some((l) => l === 'summary 42 4/4'));
  assert.ok(log.some((l) => /^result 42 void ->\d+$/.test(l)));
  // Free picks and results are recorded once, as deliveries: no event per message (it filled the disk).
  const types = repo.userEvents(sub.id).map((e) => e.type);
  assert.ok(!types.includes('sent.pick') && !types.includes('sent.result'), 'no event per free pick or result');
  assert.ok(types.includes('sent.summary'), 'everything else is still an event');
  assert.equal(log.filter((l) => l.startsWith('pick ') || l.startsWith('result ')).length, picks.length + statuses.length);
});

test('discount: against the usual (top) price, none when not cheaper', async () => {
  const { discountPct, usualPrice, PRODUCTS } = await import('../src/core/products.js');
  assert.equal(usualPrice(PRODUCTS.stake10), 19.99);
  assert.equal(discountPct(19.99, 4.99), 75);
  assert.equal(discountPct(19.99, 19.99), null);
  assert.equal(discountPct(undefined, 9.99), null);
});

test('pricing: first purchase cheapest, then user streak and odds raise the price', async () => {
  const { choosePrice } = await import('../src/core/pricing.js');
  assert.equal(choosePrice({ purchases: 0, userRun: 0, odds: 2.05 }).price, 4.99, 'first purchase: always cheapest');
  assert.equal(choosePrice({ purchases: 1, userRun: 1, odds: 1.7 }).price, 9.99, 'bought before');
  assert.equal(choosePrice({ purchases: 3, userRun: 3, odds: 1.7 }).price, 14.99, '3 wins in a row');
  assert.equal(choosePrice({ purchases: 5, userRun: 5, odds: 1.7 }).price, 19.99, '5 wins in a row');
  assert.equal(choosePrice({ purchases: 1, userRun: 0, odds: 1.95 }).price, 14.99, 'high odds: one level up');
  assert.equal(choosePrice({ purchases: 6, userRun: 6, odds: 2.1 }).price, 19.99, 'never above the top');
});

test('publisher: sendNextPickTo gives each user the next pick they have not received', async () => {
  const repo = new Repo(openDb(':memory:'));
  const engine = new MockEngine();
  let id = 0;
  const got: string[] = [];
  const sender = { sendPick: async (_s: any, p: Pick) => (got.push(p.id), ++id) } as unknown as Sender;
  const publisher = new Publisher(repo, engine, sender, { minOdds: 1.4, picksPerBatch: 3, minLeadMinutes: 30, summaryMinRun: 4, summaryWindow: 18 });
  const sub = repo.upsertSubscriber('9', 'x');
  repo.setLanguage(sub.id, 'en');
  const batch = engine.generateBatch(4);
  const eligible = batch.picks.filter((p) => p.odds >= 1.4).length;
  for (let i = 0; i < eligible; i++) assert.ok(await publisher.sendNextPickTo(sub));
  assert.equal(await publisher.sendNextPickTo(sub), null, 'nothing left in this batch');
  assert.equal(new Set(got).size, eligible, 'never the same pick twice');
});

test('publisher: open picks of earlier batches are published once, top ones free and the rest Premium', async () => {
  const repo = new Repo(openDb(':memory:'));
  const got: string[] = [];
  let id = 0;
  const sender = { sendPick: async (_s: any, p: Pick) => (got.push(p.id), ++id) } as unknown as Sender;
  const open = [
    mk('a', 1.8, 70, { batchId: 'old' }), mk('b', 1.8, 65, { batchId: 'old' }), mk('c', 1.8, 60, { batchId: 'old' }),
    mk('low', 1.2, 99, { batchId: 'old' }), // fails the odds rule
    mk('late', 1.8, 90, { batchId: 'old', kickoffAt: new Date(Date.now() + 5 * 60_000).toISOString() }), // too close to kickoff
  ];
  const engine = { name: 'fake', getLatestBatch: async () => null, getPick: async () => null, getOpenPicks: async () => open };
  const publisher = new Publisher(repo, engine, sender, { minOdds: 1.4, picksPerBatch: 2, minLeadMinutes: 30, summaryMinRun: 99, summaryWindow: 18 });
  repo.setLanguage(repo.upsertSubscriber('1', null).id, 'en');

  const first = await publisher.publishMissed();
  assert.deepEqual(first.published.map((p) => p.id), ['a', 'b', 'c']);
  assert.deepEqual(got, ['a', 'b'], 'the batch gives 2 free picks; the third is a Premium extra');
  assert.equal(repo.getPublicationByPick('c')!.audience, 'premium');

  assert.deepEqual((await publisher.publishMissed()).published, [], 'never published twice');
  assert.deepEqual(got, ['a', 'b']);

  repo.setMeta('publishing_paused', '1');
  open.push(mk('d', 1.8, 80, { batchId: 'new' }));
  assert.deepEqual((await publisher.publishMissed()).published, [], 'paused by the admin switch');
});

test('reliability: picks and results cut short by a crash are sent on the next run, never twice', async () => {
  const repo = new Repo(openDb(':memory:'));
  const engine = new MockEngine();
  let failFor: string | null = '2';
  const log: string[] = [];
  let id = 0;
  const sender = {
    sendPick: async (s: any, p: Pick) => { if (s.external_id === failFor) throw new Error('network down'); log.push(`pick ${s.external_id} ${p.id}`); return ++id; },
    sendResult: async (s: any, _r: number, p: Pick) => { if (s.external_id === failFor) throw new Error('network down'); log.push(`result ${s.external_id} ${p.id}`); return ++id; },
    sendSummary: async () => ++id,
  } as unknown as Sender;
  const publisher = new Publisher(repo, engine, sender, { minOdds: 1.4, picksPerBatch: 1, minLeadMinutes: 30, summaryMinRun: 99, summaryWindow: 18 });
  for (const ext of ['1', '2']) repo.setLanguage(repo.upsertSubscriber(ext, null).id, 'en');

  engine.generateBatch(10);
  const report = await publisher.publishLatest();
  const pick = report.selected[0]!;
  assert.deepEqual([report.deliveries, report.errors], [1, 1]);

  failFor = null; // "restart": the connection is back
  assert.deepEqual(await publisher.reconcile(), { picks: 1, results: 0 });
  assert.deepEqual(await publisher.reconcile(), { picks: 0, results: 0 }, 'nothing is sent twice');
  assert.equal(log.filter((l) => l.startsWith('pick')).length, 2);

  failFor = '2';
  assert.equal((await publisher.resolve({ pickId: pick.id, status: 'won' }))?.replies, 1);
  failFor = null;
  assert.deepEqual(await publisher.reconcile(), { picks: 0, results: 1 });
  assert.deepEqual(await publisher.reconcile(), { picks: 0, results: 0 });
  assert.equal(log.filter((l) => l.startsWith('result')).length, 2);
});

test('media: an image is loaded and uploaded once, then reused by file id', async () => {
  const { MediaCache } = await import('../src/telegram/media.js');
  const store = new Map<string, string>();
  const cache = new MediaCache({ getMedia: (k) => store.get(k), setMedia: (k, v) => void store.set(k, v), deleteMedia: (k) => void store.delete(k) });
  let loads = 0;
  const sent: string[] = [];
  const load = async () => (loads++, Buffer.from('png'));
  const sendPhoto = async (photo: string | Buffer) => {
    sent.push(typeof photo === 'string' ? `id:${photo}` : 'upload');
    return { messageId: sent.length, fileId: 'F1' };
  };
  for (let i = 0; i < 1000; i++) await cache.send('card:p1', load, sendPhoto);
  assert.equal(loads, 1, 'fetched from Metrika once for 1,000 subscribers');
  assert.equal(sent.filter((s) => s === 'upload').length, 1, 'uploaded to Telegram once');
  assert.equal(sent.filter((s) => s === 'id:F1').length, 999);
  assert.equal(await cache.send('card:missing', async () => null, sendPhoto), null);
});

test('superodds image: odds are the hero, streak shown only from 3 in a row', () => {
  const svg = (run: number) => superoddsCardSvg(PRODUCTS.superodds, { odds: 3.12, legs: 2, price: 19.99, record: { wins: 7, total: 9, run } }, 'Premium pick');
  assert.ok(svg(4).includes('@3.12'));
  assert.ok(svg(3).includes('STREAK · 3 IN A ROW'));
  assert.ok(!svg(2).includes('STREAK'), 'a run under 3 is never shown');
  assert.ok(superoddsCardSvg(PRODUCTS.megacuota, {}, 'x').includes('6.00–15.00'), 'range when the odds are unknown');
});

test('welcome: a newcomer gets the best open pick at once; the message shows the real record', async () => {
  const { welcomeMessage } = await import('../src/telegram/templates.js');
  const repo = new Repo(openDb(':memory:'));
  const got: string[] = [];
  let id = 0;
  const sender = { sendPick: async (s: any, p: Pick) => (got.push(`${s.external_id}:${p.id}`), ++id) } as unknown as Sender;
  const open = [mk('a', 1.8, 60), mk('best', 1.7, 75), mk('low', 1.2, 99)];
  const engine = { name: 'fake', getLatestBatch: async () => null, getPick: async () => null, getOpenPicks: async () => open };
  const publisher = new Publisher(repo, engine, sender, { minOdds: 1.4, picksPerBatch: 3, minLeadMinutes: 30, summaryMinRun: 99, summaryWindow: 18 });
  const ana = repo.upsertSubscriber('1', null);
  repo.setLanguage(ana.id, 'en');
  // New open picks are published for everybody first; the newcomer's first pick is the best of them.
  assert.equal((await publisher.sendFirstPick(ana))!.id, 'best');
  assert.deepEqual(got, ['1:best', '1:a'], 'both picks that pass the rules, each once');
  assert.equal(repo.getPublicationByPick('best')!.audience, 'all', 'a normal publication, not a private one');
  assert.equal(await publisher.sendFirstPick(ana), null, 'nothing else passes the rules, nothing is repeated');
  assert.deepEqual(got, ['1:best', '1:a']);
  // A later newcomer gets the best pick still open, from the same publication.
  (repo as any).db.prepare(`UPDATE publications SET published_at = datetime('now', '-1 hour')`).run();
  const bea = repo.upsertSubscriber('2', null);
  repo.setLanguage(bea.id, 'en');
  assert.equal((await publisher.sendFirstPick(bea))!.id, 'best');
  assert.deepEqual(got.slice(2), ['2:best']);

  const text = welcomeMessage({ settled: 18, wins: 13, losses: 5, hitRate: 72, roiPct: 22.9 }, 3);
  assert.ok(text.includes('<b>13 won</b> · 5 lost') && text.includes('+22.9%'));
  assert.ok(!welcomeMessage({ settled: 18, wins: 8, losses: 10, hitRate: 44, roiPct: -3.1 }, 3).includes('ROI'), 'a negative ROI is not advertised, the record still is');
  assert.ok(!welcomeMessage(null, 3).includes('Our last'));
});

test('spanish: a member who chose Español gets every core message in Spanish', async () => {
  const T = await import('../src/telegram/templates.js');
  const pick = mk('p', 1.82, 62, { market: 'Total de goles', selection: 'Más de 2.5' });
  const stats = { wins: 7, losses: 2, draws: 0, total: 9, rate: 78, run: 3, best: 4 } as any;
  const post = T.pickPost(pick, 'https://m', false, undefined, 'es');
  assert.ok(post.text.includes('Cuota 1.82') && post.text.includes('Confianza 62%') && post.text.includes('Análisis'));
  assert.ok(JSON.stringify(post.keyboard).includes('La juego'));
  assert.ok(T.resultReply(pick, 'won', stats, 'https://m', undefined, 'es').text.includes('GANADA'));
  assert.ok(T.resultReply(pick, 'lost', stats, 'https://m', undefined, 'es').text.includes('PERDIDA'));
  assert.ok(T.statsMessage(stats, [], 'es').includes('Racha: 7/9'));
  assert.ok(T.welcomeMessage({ settled: 18, wins: 13, losses: 5, hitRate: 72 }, 3, 'es').includes('13 ganados'));
  const plans = T.plansPost({ reason: 'menu', plans: [{ plan: { id: 'premium-week', label: 'Weekly', days: 7, price: 19.99, currency: 'EUR', recurring: true }, offerId: 1, checkout: { text: 'x', data: 'y' } }] }, 'es');
  assert.ok(plans.text.includes('<b>Semanal</b>') && plans.text.includes('/semana'));
  // English is untouched, and unknown languages fall back to it.
  assert.ok(T.pickPost(pick, 'https://m').text.includes('Odds 1.82'));
  // A pick sold as STAKE 10 says stake 10, whatever stake Metrika's feed gave it; a free pick keeps Metrika's.
  const { PRODUCTS } = await import('../src/core/products.js');
  assert.ok(T.pickPost({ ...pick, stakePct: 2 }, 'https://m', false, PRODUCTS.stake10, 'es').text.includes('Stake 10 | Cuota'));
  assert.ok(T.pickPost({ ...pick, stakePct: 2 }, 'https://m', false, PRODUCTS.recovery).text.includes('Stake 10 | Odds'));
  assert.ok(T.pickPost({ ...pick, stakePct: 2 }, 'https://m').text.includes('Stake 2.0% | Odds'));
  const { langOf } = await import('../src/core/i18n.js');
  assert.deepEqual([langOf('es'), langOf('it'), langOf(null)], ['es', 'en', 'en']);
});

test('channel: each free pick is posted once, then its result as a reply; Premium extras stay private', async () => {
  const repo = new Repo(openDb(':memory:'));
  const engine = new MockEngine();
  let id = 0;
  const sender = { sendPick: async () => ++id, sendResult: async () => ++id, sendSummary: async () => ++id } as unknown as Sender;
  const posts: string[] = [];
  const publisher = new Publisher(repo, engine, sender, { minOdds: 1.4, picksPerBatch: 1, minLeadMinutes: 30, summaryMinRun: 99, summaryWindow: 18 });
  publisher.setChannel({
    postPick: async (p) => (posts.push(`pick ${p.id}`), 500 + posts.length),
    postResult: async (replyTo, p, status) => (posts.push(`result ${p.id} ${status} reply→${replyTo}`), 900),
  });
  repo.setLanguage(repo.upsertSubscriber('1', null).id, 'en');
  engine.generateBatch(10);
  const [free] = (await publisher.publishLatest()).selected;
  assert.deepEqual(await publisher.syncChannel(), { picks: 1, results: 0 });
  assert.deepEqual(posts, [`pick ${free!.id}`], 'only the free pick, not the Premium extras');
  assert.deepEqual(await publisher.syncChannel(), { picks: 0, results: 0 }, 'never twice');
  await publisher.resolve({ pickId: free!.id, status: 'won' });
  await publisher.syncChannel();
  assert.equal(posts[1], `result ${free!.id} won reply→501`);
  assert.deepEqual(await publisher.syncChannel(), { picks: 0, results: 0 });
  assert.ok(repo.channelOwedPicks().length === 0 && (repo as any).db.prepare(`SELECT COUNT(*) AS n FROM publications WHERE audience = 'premium'`).get().n > 0, 'Premium extras exist and were never posted');
});

test('channel: a pick that cannot be posted does not block the results of the others', async () => {
  const repo = new Repo(openDb(':memory:'));
  const engine = new MockEngine();
  let id = 0;
  const sender = { sendPick: async () => ++id, sendResult: async () => ++id, sendSummary: async () => ++id } as unknown as Sender;
  const posts: string[] = [];
  let broken = false;
  const publisher = new Publisher(repo, engine, sender, { minOdds: 1.4, picksPerBatch: 1, minLeadMinutes: 30, summaryMinRun: 99, summaryWindow: 18 });
  publisher.setChannel({
    postPick: async (p) => {
      if (broken) throw new Error('card not available');
      return posts.push(`pick ${p.id}`) + 500;
    },
    postResult: async (_r, p, status) => posts.push(`result ${p.id} ${status}`) + 900,
  });
  repo.setLanguage(repo.upsertSubscriber('1', null).id, 'en');
  engine.generateBatch(10);
  const [first] = (await publisher.publishLatest()).selected;
  await publisher.syncChannel();
  broken = true;
  engine.generateBatch(10);
  await publisher.publishLatest();
  await publisher.resolve({ pickId: first!.id, status: 'lost' });
  assert.deepEqual(await publisher.syncChannel(), { picks: 0, results: 1 }, 'the result still goes out');
  assert.equal(posts.at(-1), `result ${first!.id} lost`);
});

test('block: a member blocked by an owner cannot come back with /start; /stop can', () => {
  const repo = new Repo(openDb(':memory:'));
  const a = repo.upsertSubscriber('1', 'ana');
  repo.setLanguage(a.id, 'en');
  repo.setBlocked(a.id); // /stop
  repo.setLanguage(a.id, 'en'); // /start again
  assert.equal(repo.getSubscriberById(a.id)!.status, 'active');
  repo.setBanned(a.id); // owner /block
  repo.setLanguage(a.id, 'es');
  assert.deepEqual([repo.getSubscriberById(a.id)!.status, repo.getSubscriberById(a.id)!.banned], ['blocked', 1]);
  repo.setUnblocked(a.id);
  assert.deepEqual([repo.getSubscriberById(a.id)!.status, repo.getSubscriberById(a.id)!.banned], ['active', 0]);
});

test('links: metrika.tips links are tagged for analytics; bookmaker affiliate links are left untouched', async () => {
  const { utm, pickPost, setUtmBot } = await import('../src/telegram/templates.js');
  assert.equal(utm('https://www.metrika.tips/dashboard/picks-explorer', 'pick'), 'https://www.metrika.tips/dashboard/picks-explorer?utm_source=telegram&utm_medium=bot&utm_campaign=metrika_publisher&utm_content=pick');
  // Once the bot knows who it is, its username tells it apart from any other bot in Metrika's analytics.
  setUtmBot('Apuestas_Deportivass_Bot');
  assert.equal(utm('https://www.metrika.tips', 'activation'), 'https://www.metrika.tips/?utm_source=telegram&utm_medium=bot&utm_campaign=apuestas_deportivass_bot&utm_content=activation');
  setUtmBot('metrika_publisher');
  assert.equal(utm('https://aff.betano.com/x?id=1', 'pick'), 'https://aff.betano.com/x?id=1');
  assert.equal(utm('https://www.metrika.tips/a?utm_source=x', 'pick'), 'https://www.metrika.tips/a?utm_source=x', 'never tagged twice');
  assert.equal(utm('', 'pick'), '');
  const kb = JSON.stringify(pickPost(mk('p', 1.8, 60), 'https://www.metrika.tips/dashboard/picks-explorer').keyboard);
  assert.ok(kb.includes('utm_content=pick') && kb.includes('https://op.example'));
});

test('results: losses go before winners, and a loss is never left as the last message', async () => {
  const repo = new Repo(openDb(':memory:'));
  const engine = new MockEngine();
  const log: string[] = [];
  let id = 100;
  const sender = {
    sendPick: async (_s: any, pick: Pick) => (log.push(`pick ${pick.id}`), ++id),
    sendResult: async (_s: any, _r: number, _p: Pick, status: string) => (log.push(`result ${status}`), ++id),
    sendSummary: async () => ++id,
    sendShareable: async () => ++id,
    sendOffer: async () => ++id,
    sendImage: async () => 0,
    sendPlans: async () => ++id,
    sendText: async () => ++id,
  } as unknown as Sender;
  const publisher = new Publisher(repo, engine, sender, {
    minOdds: 1.4, picksPerBatch: 3, minLeadMinutes: 30, summaryMinRun: 99, summaryWindow: 18, lossHoldHours: 12,
  });
  const channel: string[] = [];
  publisher.setChannel({
    postPick: async (pick) => (channel.push(`pick ${pick.id}`), ++id),
    postResult: async (_r, _p, status) => (channel.push(`result ${status}`), ++id),
  });
  const sub = repo.upsertSubscriber('42', 'tester');
  repo.setLanguage(sub.id, 'en');
  engine.generateBatch(10);
  const [a, b, c] = (await publisher.publishLatest()).selected;
  await publisher.syncChannel();
  log.length = 0;
  channel.length = 0;

  // A loss alone waits: nothing is sent, in the chat or in the channel.
  assert.equal((await publisher.resolve({ pickId: a!.id, status: 'lost' }))?.replies, 0);
  await publisher.syncChannel();
  assert.deepEqual(log, []);
  assert.deepEqual(channel, []);

  // A win arrives: the loss goes first, the win ends the chat.
  await publisher.resolve({ pickId: b!.id, status: 'won' });
  await publisher.syncChannel();
  assert.deepEqual(log, ['result lost', 'result won']);
  assert.deepEqual(channel, ['result lost', 'result won']);

  // Another loss waits again, until the next pick is sent after it.
  await publisher.resolve({ pickId: c!.id, status: 'lost' });
  engine.generateBatch(10);
  const next = (await publisher.publishLatest()).selected;
  await publisher.syncChannel();
  assert.equal(log[2], 'result lost');
  assert.equal(log[3], `pick ${next[0]!.id}`);
  assert.equal(channel[2], 'result lost');
  assert.ok(String(channel[3]).startsWith('pick '));
});

test('streak: best run, 20 results at most, restarts under 66% after three losses', async () => {
  const { streakWindow, computeStats } = await import('../src/core/stats.js');
  // Letters are oldest → newest; the function takes newest first.
  const run = (s: string) => {
    const st = computeStats(streakWindow([...s].reverse().map((ch) => ({ status: ch === 'W' ? 'won' : ch === 'L' ? 'lost' : 'void' }) as const)));
    return `${st.wins}/${st.total}`;
  };
  assert.equal(run('WWLWWWWLWW'), '8/10', 'a good streak is shown whole');
  assert.equal(run('LLWLWWWW'), '4/4', 'the best start is chosen');
  assert.equal(run('W'.repeat(30)), '20/20', 'never more than 20 results');
  assert.equal(run('WWWWWWWWWWLLL'), '10/13', 'three losses do not restart a streak still above 66%');
  assert.equal(run('WLWLLL'), '0/0', 'under 66% and three losses in a row: it restarts');
  assert.equal(run('WLWLLLWW'), '2/2', 'after a restart only the new results count');
  assert.equal(run('WLWLLLWLW'), '1/1', 'results before the restart never come back');
  assert.equal(run('WLWLLWW'), '2/2', 'two losses alone do not restart it');
});

test('free picks are rationed: none while picks are open, three at most, none with a paid pick pending', async () => {
  const mk = (waitForResults: boolean) => {
    const repo = new Repo(openDb(':memory:'));
    const engine = new MockEngine();
    const got: string[] = [];
    let id = 100;
    const sender = {
      sendPick: async (_s: any, pick: Pick) => (got.push(pick.id), ++id),
      sendResult: async () => ++id, sendSummary: async () => ++id, sendShareable: async () => ++id,
      sendOffer: async () => ++id, sendImage: async () => 0, sendPlans: async () => ++id, sendText: async () => ++id,
    } as unknown as Sender;
    const publisher = new Publisher(repo, engine, sender, {
      minOdds: 1.4, picksPerBatch: 5, minLeadMinutes: 30, summaryMinRun: 99, summaryWindow: 18,
      freeLimits: { maxOpen: 3, waitForResults },
    });
    const sub = repo.upsertSubscriber('42', 'tester');
    repo.setLanguage(sub.id, 'en');
    return { repo, engine, publisher, got, sub };
  };

  // Five free picks in the batch: only three reach a free member.
  const a = mk(true);
  a.engine.generateBatch(10);
  await a.publisher.publishLatest();
  assert.equal(a.got.length, 3, 'never more than three open');
  await a.publisher.sendOwedPicks();
  assert.equal(a.got.length, 3, 'nothing more while they are open');
  // One result is not enough when we wait for all of them…
  await a.publisher.resolve({ pickId: a.got[0]!, status: 'won' });
  await a.publisher.sendOwedPicks();
  assert.equal(a.got.length, 3);
  // …once all three have a result, the rest of the batch can go.
  await a.publisher.resolve({ pickId: a.got[1]!, status: 'won' });
  await a.publisher.resolve({ pickId: a.got[2]!, status: 'won' });
  await a.publisher.sendOwedPicks();
  assert.equal(a.got.length, 5);

  // Without waiting for results: a freed slot is filled, still three at most.
  const b = mk(false);
  b.engine.generateBatch(10);
  await b.publisher.publishLatest();
  assert.equal(b.got.length, 3);
  await b.publisher.resolve({ pickId: b.got[0]!, status: 'won' });
  await b.publisher.sendOwedPicks();
  assert.equal(b.got.length, 4);

  // A paid pick without a result blocks free picks.
  const c = mk(true);
  const paid = { ...c.engine.generateBatch(1).picks[0]!, id: 'paid-1' };
  const pubId = c.repo.insertPublication(paid, 'paid', 'stake10', 'direct');
  c.repo.insertDelivery({ publication_id: pubId, subscriber_id: c.sub.id, kind: 'pick', message_id: 1 });
  c.engine.generateBatch(10);
  await c.publisher.publishLatest();
  assert.equal(c.got.length, 0, 'no free pick while STAKE 10 is pending');
  await c.publisher.resolve({ pickId: 'paid-1', status: 'won' });
  await c.publisher.sendOwedPicks();
  assert.equal(c.got.length, 3);

  // Premium members are not rationed.
  const d = mk(true);
  d.repo.addSubscriptionPeriod({ subscriberId: d.sub.id, planId: 'premium-week', endsAt: new Date(Date.now() + 7 * 86_400_000), amount: 19.99, currency: 'EUR', provider: 'simulated', recurringId: 0 });
  d.engine.generateBatch(10);
  await d.publisher.publishLatest();
  assert.ok(d.got.length > 3, 'Premium gets them all');
});

test('random share: each member gets 2 picks of the batch, a different pair per member, never more', async () => {
  const repo = new Repo(openDb(':memory:'));
  const engine = new MockEngine();
  const got = new Map<string, string[]>();
  let id = 100;
  const sender = {
    sendPick: async (s: any, pick: Pick) => (got.set(s.external_id, [...(got.get(s.external_id) ?? []), pick.id]), ++id),
    sendResult: async () => ++id, sendSummary: async () => ++id, sendShareable: async () => ++id,
    sendOffer: async () => ++id, sendImage: async () => 0, sendPlans: async () => ++id, sendText: async () => ++id,
  } as unknown as Sender;
  const publisher = new Publisher(repo, engine, sender, {
    minOdds: 1.4, picksPerBatch: 2, minLeadMinutes: 30, summaryMinRun: 99, summaryWindow: 18,
    freeLimits: { maxOpen: 3, waitForResults: true }, randomPerMember: true,
  });
  for (let i = 1; i <= 40; i++) repo.setLanguage(repo.upsertSubscriber(String(i), `u${i}`).id, 'en');
  const batch = engine.generateBatch(10);
  const eligible = batch.picks.filter((p) => p.odds >= 1.4).length;
  assert.ok(eligible >= 4, 'the batch has enough picks to choose from');
  await publisher.publishLatest();
  assert.equal(got.size, 40);
  for (const picks of got.values()) assert.equal(picks.length, 2, 'two picks each');
  const pairs = new Set([...got.values()].map((p) => [...p].sort().join('+')));
  assert.ok(pairs.size >= 4, `members get different pairs (got ${pairs.size} distinct)`);
  const used = new Set([...got.values()].flat());
  assert.equal(used.size, eligible, 'every pick of the batch is used by somebody');
  // Later rounds, and results coming in, never top a member up beyond 2 of the same batch.
  await publisher.sendOwedPicks();
  for (const pickId of got.get('1')!) await publisher.resolve({ pickId, status: 'won' });
  await publisher.sendOwedPicks();
  assert.equal(got.get('1')!.length, 2, 'still two from this batch');
});

test('pick post: no confidence line when the confidence is 0', async () => {
  const { pickPost } = await import('../src/telegram/templates.js');
  assert.ok(!pickPost(mk('z', 2, 0), 'https://www.metrika.tips', false, undefined, 'es').text.includes('Confianza'));
  assert.ok(pickPost(mk('c', 2, 62), 'https://www.metrika.tips', false, undefined, 'es').text.includes('Confianza 62%'));
});

test('free picks: two a day at most per member, however many batches arrive (Premium has no such limit)', async () => {
  const run = async (perDay: number | undefined, premiumMember = false) => {
    const db = openDb(':memory:');
    const repo = new Repo(db);
    const engine = new MockEngine();
    const got = new Map<string, string[]>();
    let id = 100;
    const sender = {
      sendPick: async (s: any, pick: Pick) => (got.set(s.external_id, [...(got.get(s.external_id) ?? []), pick.id]), ++id),
      sendResult: async () => ++id, sendSummary: async () => ++id, sendShareable: async () => ++id,
      sendOffer: async () => ++id, sendImage: async () => 0, sendPlans: async () => ++id, sendText: async () => ++id,
    } as unknown as Sender;
    const publisher = new Publisher(repo, engine, sender, {
      minOdds: 1.4, picksPerBatch: 2, minLeadMinutes: 30, summaryMinRun: 99, summaryWindow: 18,
      freeLimits: { maxOpen: 3, waitForResults: true, perDay }, randomPerMember: true,
    });
    for (let i = 1; i <= 12; i++) repo.setLanguage(repo.upsertSubscriber(String(i), `u${i}`).id, 'en');
    if (premiumMember) repo.addSubscription({ subscriberId: repo.getSubscriber('12')!.id, planId: 'premium-week', days: 7, amount: 0, currency: 'EUR', provider: 'simulated' });
    const settle = async () => {
      for (const pickId of new Set([...got.values()].flat())) await publisher.resolve({ pickId, status: 'won' });
    };
    // Morning batch: two each. Its results arrive, then a second batch the same day.
    engine.generateBatch(10);
    await publisher.publishLatest();
    await settle();
    engine.generateBatch(10);
    await publisher.publishLatest();
    await publisher.sendOwedPicks();
    return { db, repo, publisher, got, settle };
  };

  const free = await run(undefined);
  for (const picks of free.got.values()) assert.equal(picks.length, 4, 'without a daily limit the second batch goes out too');

  const capped = await run(2, true);
  assert.equal(capped.got.size, 12);
  const premium = capped.got.get('12')!;
  capped.got.delete('12');
  assert.ok(premium.length > 2, `Premium is not held to two a day (got ${premium.length})`);
  for (const picks of capped.got.values()) assert.equal(picks.length, 2, 'two today, although nothing of theirs is open and a new batch is live');
  assert.equal(capped.repo.freePicksToday(1), 2);
  assert.equal(capped.publisher.mayGetFreePick(capped.repo.getSubscriberById(1)!), false);
  assert.deepEqual(await capped.publisher.sendWelcomePicks(capped.repo.getSubscriberById(1)!, 3, [mk('w1', 2, 60), mk('w2', 2, 60), mk('w3', 2, 60)]), [], 'nor through the welcome path');
  // A new day: the count starts again, and what is still live goes out.
  capped.db.exec(`UPDATE subscribers SET free_day = date('now', '-1 day')`);
  assert.equal(capped.repo.freePicksToday(1), 0);
  await capped.publisher.sendOwedPicks();
  for (const picks of capped.got.values()) assert.equal(picks.length, 4, 'two more the next day');

  // A member who joins gets two at the welcome, not three, and nothing else that day.
  const late = capped.repo.upsertSubscriber('99', 'late');
  capped.repo.setLanguage(late.id, 'en');
  const welcome = await capped.publisher.sendWelcomePicks(capped.repo.getSubscriberById(late.id)!, 3, [mk('n1', 2, 60), mk('n2', 2, 60), mk('n3', 2, 60)]);
  assert.equal(welcome.length, 2, 'two at the welcome');
  assert.equal(capped.publisher.mayGetFreePick(capped.repo.getSubscriberById(late.id)!), false);
});

test('free picks: when the daily count is added to an existing database, today\'s sends are counted', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'publisher-'));
  try {
    const file = join(dir, 'p.db');
    const db = openDb(file);
    const repo = new Repo(db);
    const [a, b, c] = ['1', '2', '3'].map((x) => repo.upsertSubscriber(x, `u${x}`).id) as [number, number, number];
    const free = repo.insertPublication(mk('f', 2, 60), 'b1', 'free', 'all');
    const free2 = repo.insertPublication(mk('g', 2, 60), 'b1', 'free', 'all');
    const paid = repo.insertPublication(mk('s', 2, 60), 'paid', 'stake10', 'direct');
    repo.insertDelivery({ publication_id: free, subscriber_id: a, kind: 'pick', message_id: 1 });
    repo.insertDelivery({ publication_id: free2, subscriber_id: a, kind: 'pick', message_id: 2 });
    repo.insertDelivery({ publication_id: free, subscriber_id: a, kind: 'result', message_id: 3 }); // a result is not a pick
    repo.insertDelivery({ publication_id: paid, subscriber_id: b, kind: 'pick', message_id: 4 }); // a paid pick is not a free one
    repo.insertDelivery({ publication_id: free, subscriber_id: b, kind: 'pick', message_id: null, error: 'blocked' }); // never arrived
    repo.insertDelivery({ publication_id: free, subscriber_id: c, kind: 'pick', message_id: 5 });
    db.exec(`UPDATE deliveries SET sent_at = datetime('now', '-1 day') WHERE subscriber_id = ${c}`); // yesterday's
    // The database as it was before the daily count existed.
    db.exec('ALTER TABLE subscribers DROP COLUMN free_day; ALTER TABLE subscribers DROP COLUMN free_today');
    db.close();
    const again = new Repo(openDb(file));
    assert.deepEqual([a, b, c].map((id) => again.freePicksToday(id)), [2, 0, 0]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('saving: a pick that cannot be recorded is never sent twice; sending stops until a test save works', async () => {
  const repo = new Repo(openDb(':memory:'));
  const engine = new MockEngine();
  const got = new Map<string, string[]>();
  let id = 100;
  const sender = {
    sendPick: async (s: any, pick: Pick) => (got.set(s.external_id, [...(got.get(s.external_id) ?? []), pick.id]), ++id),
    sendResult: async () => ++id, sendSummary: async () => ++id, sendShareable: async () => ++id,
    sendOffer: async () => ++id, sendImage: async () => 0, sendPlans: async () => ++id, sendText: async () => ++id,
  } as unknown as Sender;
  const publisher = new Publisher(repo, engine, sender, {
    minOdds: 1.4, picksPerBatch: 2, minLeadMinutes: 30, summaryMinRun: 99, summaryWindow: 18, randomPerMember: true, concurrency: 1,
  });
  const told: string[] = [];
  publisher.onStorage = (state, detail) => void told.push(`${state}: ${detail}`);
  for (let i = 1; i <= 20; i++) repo.setLanguage(repo.upsertSubscriber(String(i), `u${i}`).id, 'en');
  const sends = () => [...got.values()].flat().length;

  // The disk fills in the middle of a send: the message goes out, and recording it fails.
  const insert = repo.insertDelivery.bind(repo);
  let full = true;
  let probe: string | null = null; // the test save still passes at first: the failure shows on a real delivery
  repo.insertDelivery = (d) => {
    if (full) throw new Error('database or disk is full');
    insert(d);
  };
  const saveError = repo.saveError.bind(repo);
  repo.saveError = () => (full ? probe : saveError());
  engine.generateBatch(10);
  await publisher.publishLatest();
  assert.equal(sends(), 1, 'one message went out unrecorded, and the run ended there');
  assert.deepEqual(told, ['down: database or disk is full'], 'the owners are told once');
  assert.ok(publisher.savingStoppedAt !== null);

  // Run after run, nothing is sent while saving fails (on 2026-12-10 this loop sent 900,000 messages).
  probe = 'database or disk is full';
  for (let i = 0; i < 5; i++) await publisher.sendOwedPicks();
  assert.equal(sends(), 1);
  assert.equal(publisher.storageOk(Date.now() + 31_000), false, 'the test save is tried again after 30 seconds, and still fails');
  assert.equal(await publisher.deliver(repo.getSubscriberById(5)!, null, 'text', async () => ++id), false, 'nor a single message');
  assert.deepEqual(told, ['down: database or disk is full']);

  // The disk is enlarged: the next test save works, the owners are told, and everybody gets their two picks.
  full = false;
  assert.equal(publisher.storageOk(Date.now() + 62_000), true);
  assert.equal(told.length, 2);
  assert.match(told[1]!, /^up: \d+ min$/);
  await publisher.sendOwedPicks();
  assert.equal(got.size, 20);
  const counts = [...got.values()].map((p) => p.length).sort((a, b) => a - b);
  assert.deepEqual(counts, [...Array(19).fill(2), 3], 'two each; only the one unrecorded pick went out a second time');
});

test('saving: a full disk found by the test save before a send means not one message goes out', async () => {
  const repo = new Repo(openDb(':memory:'));
  const engine = new MockEngine();
  let sent = 0;
  const sender = {
    sendPick: async () => ++sent, sendResult: async () => ++sent, sendSummary: async () => ++sent, sendShareable: async () => ++sent,
    sendOffer: async () => ++sent, sendImage: async () => 0, sendPlans: async () => ++sent, sendText: async () => ++sent,
  } as unknown as Sender;
  const publisher = new Publisher(repo, engine, sender, { minOdds: 1.4, picksPerBatch: 2, minLeadMinutes: 30, summaryMinRun: 99, summaryWindow: 18 });
  const told: string[] = [];
  publisher.onStorage = (state, detail) => void told.push(`${state}: ${detail}`);
  for (let i = 1; i <= 20; i++) repo.setLanguage(repo.upsertSubscriber(String(i), `u${i}`).id, 'en');
  engine.generateBatch(10);
  await publisher.publishLatest({ send: false });
  repo.saveError = () => 'database or disk is full';
  for (let i = 0; i < 3; i++) await publisher.sendOwedPicks();
  await publisher.sendOwedResults();
  assert.equal(sent, 0);
  assert.deepEqual(told, ['down: database or disk is full']);
});
