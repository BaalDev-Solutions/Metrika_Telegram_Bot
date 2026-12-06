import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { MetrikaApiError, MetrikaEngine, scoreText, verifyMetrikaWebhookSignature } from '../src/engine/metrikaEngine.js';
import { metrikaWebhookHandler } from '../src/engine/metrikaWebhook.js';
import { openDb } from '../src/db/index.js';
import { Repo } from '../src/db/repo.js';

const PICK = {
  id: 'p-1', batchId: 'b-1', sport: 'football', league: 'LaLiga', homeTeam: 'Osasuna', awayTeam: 'Elche',
  kickoffAt: '2099-12-06T13:00:00.000Z', expiresAt: '2099-12-06T12:30:00.000Z', market: 'Over/Under 2.5 Goals',
  marketFamily: 'goals', selection: 'Under 2.5 Goals', odds: 1.81, operator: 'Betano', confidence: 66, stakePct: 1.5,
  analysis: { en: 'Verified statistical narrative...' }, status: 'open', score: null,
};

type Route = (url: URL, headers: Record<string, string>) => Response;
function fakeMetrika(routes: Record<string, Route>) {
  const calls: Array<{ path: string; headers: Record<string, string> }> = [];
  globalThis.fetch = (async (url: URL, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    calls.push({ path: url.pathname, headers });
    const route = routes[url.pathname];
    return route ? route(url, headers) : new Response('{}', { status: 404 });
  }) as typeof fetch;
  return calls;
}
const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { status: 200, ...init });

test('metrika: latest batch with picks, operator from catalog, ETag → 304 reuses it', async () => {
  const calls = fakeMetrika({
    '/api/v1/external/picks/batches/latest': (_u, h) =>
      h['If-None-Match'] === '"v1"'
        ? new Response(null, { status: 304 })
        : json({ batchId: 'b-1', generatedAt: '2099-01-01T00:00:00Z', picks: [PICK] }, { headers: { ETag: '"v1"' } }),
    '/api/v1/external/picks/operators': () => json([{ id: 'betano', name: 'Betano', affiliateUrl: 'https://aff.example/betano' }]),
  });
  const engine = new MetrikaEngine('https://www.metrika.tips', 'mka_test');
  const batch = await engine.getLatestBatch();
  assert.equal(batch!.id, 'b-1');
  const pick = batch!.picks[0]!;
  assert.equal(pick.operator.affiliateUrl, 'https://aff.example/betano');
  assert.equal(pick.analysis, 'Verified statistical narrative...');
  assert.equal(pick.expiresAt, PICK.expiresAt);
  assert.equal(calls[0]!.headers.Authorization, 'Bearer mka_test');

  const again = await engine.getLatestBatch();
  assert.equal(again, batch, '304 returns the cached batch');
});

test('metrika: a settled pick carries the score as text (the feed sends an object)', async () => {
  fakeMetrika({
    '/api/v1/external/picks/p-1': () =>
      json({ ...PICK, status: 'lost', score: { home: 3, away: 1, decidedOnPenalties: false } }),
    '/api/v1/external/picks/operators': () => json([]),
  });
  const pick = await new MetrikaEngine('https://www.metrika.tips', 'mka_test').getPick('p-1');
  assert.equal(pick!.status, 'lost');
  assert.equal(pick!.score, '3-1');

  assert.equal(scoreText({ home: 0, away: 0, decidedOnPenalties: true }), '0-0 (pens)');
  assert.equal(scoreText('2-0'), '2-0');
  assert.equal(scoreText(null), undefined);
  assert.equal(scoreText({ home: 1 }), undefined);
});

test('metrika: ticket 409 (not won) → null; 429 pauses calls with Retry-After', async () => {
  fakeMetrika({
    '/api/v1/external/picks/p-1/ticket.png': () => json({ code: 'pick_not_won' }, { status: 409 }),
    '/api/v1/external/picks/p-2': () => json({ code: 'picks_limit_reached' }, { status: 429, headers: { 'Retry-After': '30' } }),
  });
  const engine = new MetrikaEngine('https://www.metrika.tips', 'mka_test');
  assert.equal(await engine.getTicketImage('p-1'), null);
  await assert.rejects(engine.getPick('p-2'), (e: MetrikaApiError) => e.status === 429 && e.retryAfter === 30);
  await assert.rejects(engine.getPick('p-3'), (e: MetrikaApiError) => e.code === 'paused');
});

test('metrika: 401 explains the token', async () => {
  fakeMetrika({ '/api/v1/external/picks/p-1': () => json({ code: 'unauthorized' }, { status: 401 }) });
  const engine = new MetrikaEngine('https://www.metrika.tips', 'mka_bad');
  await assert.rejects(engine.getPick('p-1'), /METRIKA_API_TOKEN/);
});

function sign(body: string, secret: string, ts: number) {
  return { ts: String(ts), sig: 'sha256=' + createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex') };
}

test('metrika webhook: signature with timestamp, 300 s anti-replay', () => {
  const body = '{"id":"e1"}';
  const now = 1_800_000_000;
  const { ts, sig } = sign(body, 'whsec', now);
  const v = (o: object) => verifyMetrikaWebhookSignature({ rawBody: body, timestampHeader: ts, signatureHeader: sig, secret: 'whsec', nowSeconds: now, ...o });
  assert.ok(v({}));
  assert.ok(!v({ secret: 'other' }));
  assert.ok(!v({ nowSeconds: now + 301 }), 'too old');
  assert.ok(!v({ rawBody: body + ' ' }), 'body changed');
  assert.ok(!v({ signatureHeader: 'sha256=zz' }));
});

test('metrika webhook: pick.resolved handled once, test ping is a no-op', async () => {
  const repo = new Repo(openDb(':memory:'));
  const resolved: string[] = [];
  const publisher = { resolve: async (r: any) => (resolved.push(`${r.pickId}:${r.status}`), null), publishLatest: async () => ({}) } as any;
  const handler = metrikaWebhookHandler('whsec', repo, publisher);
  const send = (event: object) => {
    const body = JSON.stringify(event);
    const { ts, sig } = sign(body, 'whsec', Math.floor(Date.now() / 1000));
    return handler(Buffer.from(body), { 'x-metrika-timestamp': ts, 'x-metrika-signature': sig });
  };
  const ev = { version: 1, id: 'evt-1', event: 'pick.resolved', occurredAt: '', data: { pickId: 'p-1', status: 'won', score: '2-0' } };
  assert.equal((await send(ev)).status, 200);
  assert.deepEqual((await send(ev)).body, { received: true, duplicate: true });
  assert.deepEqual((await send({ ...ev, id: 't', event: 'webhook.test' })).body, { received: true, test: true });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(resolved, ['p-1:won']);
  assert.equal((await handler(Buffer.from('{}'), {})).status, 401);
});
