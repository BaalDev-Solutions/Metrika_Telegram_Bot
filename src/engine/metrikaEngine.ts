import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Batch, EngineRecord, Operator, Pick, PickStatus, PredictionEngine } from './types.js';
import { makeCombo } from '../core/products.js';

/**
 * METRIKA TIPS Picks Feed client (Official Agent Integration Blueprint, /api/v1/external/picks/*).
 *
 *   GET /batches/latest?include=picks,combos  (ETag / If-None-Match → 304)
 *   GET /picks?batchId=…                       filtered list (server policy enforced)
 *   GET /picks/{id}                            live status, also after superseded
 *   GET /picks/{id}/card.png                   official 1200×630 card
 *   GET /picks/{id}/ticket.png                 winner ticket (409 pick_not_won otherwise)
 *   GET /picks/operators                       bookmakers with affiliate / CTA URLs
 *
 * Auth: Authorization: Bearer mka_… (METRIKA_API_TOKEN). Rate limit 120 req/min.
 * The bot never touches Metrika's database or code: HTTPS only.
 */

export class MetrikaApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** Seconds to wait (429 / 503). */
    readonly retryAfter?: number,
  ) {
    super(message);
  }
}

const BASE_PATH = '/api/v1/external/picks';
const OPERATORS_TTL_MS = 60 * 60_000;

export class MetrikaEngine implements PredictionEngine {
  readonly name = 'metrika';
  private etag: string | null = null;
  private lastBatch: Batch | null = null;
  private operators: Map<string, Operator> | null = null;
  private operatorsAt = 0;
  /** Do not call the API before this time (after a 429 / 503). */
  private pausedUntil = 0;

  constructor(
    private readonly baseUrl: string,
    private readonly token: string,
    private readonly lang = 'en',
  ) {
    if (!token) throw new Error('METRIKA_API_TOKEN is required when ENGINE=metrika');
  }

  async getLatestBatch(): Promise<Batch | null> {
    const res = await this.request(`${BASE_PATH}/batches/latest?include=picks&lang=${this.lang}`, {
      ...(this.etag ? { 'If-None-Match': this.etag } : {}),
    });
    if (res.status === 304) return this.lastBatch; // unchanged: the publisher dedupes by batch id
    if (res.status === 404) return null;
    const body = (await res.json()) as Record<string, any>;
    this.etag = res.headers.get('ETag');
    const raw = body.batch ?? body;
    const picksRaw: unknown[] = raw.picks ?? body.picks ?? [];
    const ops = await this.operatorCatalog();
    this.lastBatch = {
      id: String(raw.batchId ?? raw.id),
      generatedAt: raw.generatedAt,
      nextGenerationAt: raw.nextGenerationAt,
      picks: picksRaw.map((p) => toPick(p, this.lang, ops)),
    };
    return this.lastBatch;
  }

  async getPick(pickId: string, lang = this.lang): Promise<Pick | null> {
    const res = await this.request(`${BASE_PATH}/${encodeURIComponent(pickId)}?lang=${lang}`);
    if (res.status === 404) return null;
    const body = (await res.json()) as Record<string, any>;
    return toPick(body.pick ?? body, lang, await this.operatorCatalog());
  }

  /** Metrika's verified record over its latest settled picks (GET /picks/stats). */
  async getRecord(): Promise<EngineRecord | null> {
    const res = await this.request(`${BASE_PATH}/stats?lang=${this.lang}`);
    if (res.status === 404) return null;
    const s = ((await res.json()) as any).stats;
    if (!s || !Number(s.settled)) return null;
    return { settled: Number(s.settled), wins: Number(s.wins), losses: Number(s.losses), hitRate: Number(s.hitRate), roiPct: s.roiPct == null ? undefined : Number(s.roiPct), winStreak: s.currentWinStreak == null ? undefined : Number(s.currentWinStreak) };
  }

  /** Every active pick, whatever its batch: a pick stays here after a newer batch replaces its own. */
  async getOpenPicks(): Promise<Pick[]> {
    const res = await this.request(`${BASE_PATH}?lang=${this.lang}`);
    if (res.status === 404) return [];
    const body = (await res.json()) as Record<string, any>;
    const ops = await this.operatorCatalog();
    return ((body.picks ?? []) as unknown[]).map((p) => toPick(p, this.lang, ops));
  }

  /** Metrika's uncorrelated doubles and trebles for the latest batch, as combo Picks. */
  async getCombos(): Promise<Pick[]> {
    const res = await this.request(`${BASE_PATH}/combos?lang=${this.lang}`);
    if (res.status === 404) return [];
    const body = (await res.json()) as any;
    const ops = await this.operatorCatalog();
    return ((body.combos ?? []) as any[])
      .map((c) => (c.legs ?? []).map((l: unknown) => toPick(l, this.lang, ops)) as Pick[])
      .filter((legs) => legs.length >= 2)
      .map((legs) => makeCombo(legs));
  }

  async getCardImage(pickId: string, lang = this.lang): Promise<Buffer | null> {
    return this.image(`${BASE_PATH}/${encodeURIComponent(pickId)}/card.png?lang=${lang}`);
  }

  async getTicketImage(pickId: string, lang = this.lang): Promise<Buffer | null> {
    return this.image(`${BASE_PATH}/${encodeURIComponent(pickId)}/ticket.png?lang=${lang}`);
  }

  /** Bookmaker catalog, cached for an hour. Keys are lower-case names and ids. */
  async operatorCatalog(): Promise<Map<string, Operator>> {
    if (this.operators && Date.now() - this.operatorsAt < OPERATORS_TTL_MS) return this.operators;
    try {
      const res = await this.request(`${BASE_PATH}/operators?lang=${this.lang}`);
      const body = (await res.json()) as any;
      const list: any[] = Array.isArray(body) ? body : (body.operators ?? body.data ?? []);
      const map = new Map<string, Operator>();
      for (const o of list) {
        const op: Operator = {
          id: String(o.id ?? o.slug ?? o.name),
          name: String(o.name ?? o.id),
          // No affiliate link yet → Metrika's fallback CTA (the operator catalog has `fallbackCtaUrl`).
          affiliateUrl: o.affiliateUrl ?? o.cpaUrl ?? o.ctaUrl ?? o.fallbackCtaUrl ?? body.defaultCtaUrl ?? '',
          shortUrl: o.shortUrl ?? undefined,
        };
        map.set(op.name.toLowerCase(), op);
        map.set(op.id.toLowerCase(), op);
      }
      this.operators = map;
      this.operatorsAt = Date.now();
    } catch (e) {
      console.error('Metrika operators failed', e instanceof Error ? e.message : e);
      this.operators ??= new Map();
    }
    return this.operators;
  }

  private async image(path: string): Promise<Buffer | null> {
    const res = await this.request(path, { Accept: 'image/png' }, [404, 409]);
    if (res.status === 404 || res.status === 409) return null; // e.g. 409 pick_not_won
    return Buffer.from(await res.arrayBuffer());
  }

  /** Authenticated GET with the error handling the spec asks for. */
  private async request(path: string, headers: Record<string, string> = {}, allow: number[] = [404]): Promise<Response> {
    if (Date.now() < this.pausedUntil) {
      throw new MetrikaApiError(429, 'paused', `Metrika API paused for ${Math.ceil((this.pausedUntil - Date.now()) / 1000)}s`);
    }
    const res = await fetch(new URL(path, this.baseUrl), {
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: 'application/json',
        'X-Telegram-Language-Code': this.lang,
        'X-Integration-Actor': 'metrika-publisher',
        ...headers,
      },
    });
    if (res.ok || res.status === 304 || allow.includes(res.status)) return res;

    let code = String(res.status);
    let message = res.statusText;
    try {
      const body = (await res.json()) as any;
      code = body.code ?? body.error ?? code;
      message = body.message ?? body.error ?? message;
    } catch {
      /* not JSON */
    }
    const retryAfter = Number(res.headers.get('Retry-After')) || undefined;
    if (res.status === 429 || res.status === 503) this.pausedUntil = Date.now() + (retryAfter ?? 60) * 1000;
    const hint =
      res.status === 401
        ? ' (check METRIKA_API_TOKEN)'
        : res.status === 403
          ? ' (service disabled for this integration in /admin?tab=api-integrations)'
          : '';
    throw new MetrikaApiError(res.status, code, `Metrika ${path} → ${res.status} ${code}: ${message}${hint}`, retryAfter);
  }
}

/** Maps a Metrika pick to the bot's Pick. */
export function toPick(raw: unknown, lang: string, operators: Map<string, Operator>): Pick {
  const r = raw as Record<string, any>;
  const opName = typeof r.operator === 'string' ? r.operator : (r.operator?.name ?? 'Operator');
  const fromCatalog = operators.get(String(opName).toLowerCase());
  const operator: Operator =
    typeof r.operator === 'object' && r.operator?.affiliateUrl
      ? r.operator
      : (fromCatalog ?? { id: String(opName).toLowerCase(), name: String(opName), affiliateUrl: r.telegram?.ctaUrl ?? '' });
  const analysis =
    typeof r.analysis === 'string' ? r.analysis : (r.analysis?.[lang] ?? r.analysis?.en ?? Object.values(r.analysis ?? {})[0] ?? '');
  return {
    id: String(r.id),
    sport: r.sport,
    league: r.league,
    market: r.market,
    marketFamily: r.marketFamily,
    batchId: r.batchId ? String(r.batchId) : undefined,
    selection: r.selection,
    homeTeam: r.homeTeam,
    awayTeam: r.awayTeam,
    kickoffAt: r.kickoffAt,
    expiresAt: r.expiresAt ?? r.telegram?.expiresAt ?? undefined,
    odds: Number(r.odds),
    confidence: Number(r.confidence),
    stakePct: Number(r.stakePct),
    operator,
    analysis: String(analysis),
    status: (r.status ?? 'open') as PickStatus,
    score: scoreText(r.score),
  };
}

/**
 * The final score as text. The feed sends an object ({ home, away, decidedOnPenalties }),
 * older payloads a plain string; anything else is ignored.
 */
export function scoreText(score: unknown): string | undefined {
  if (typeof score === 'string') return score || undefined;
  if (score && typeof score === 'object') {
    const s = score as { home?: unknown; away?: unknown; decidedOnPenalties?: unknown };
    if (s.home == null || s.away == null) return undefined;
    return `${s.home}-${s.away}${s.decidedOnPenalties ? ' (pens)' : ''}`;
  }
  return undefined;
}

/**
 * Verifies a Metrika webhook: X-Metrika-Signature = sha256=<hex HMAC of `${timestamp}.${rawBody}`>,
 * X-Metrika-Timestamp within maxSkewSeconds (anti-replay).
 */
export function verifyMetrikaWebhookSignature(params: {
  rawBody: string;
  timestampHeader: string | null | undefined;
  signatureHeader: string | null | undefined;
  secret: string;
  maxSkewSeconds?: number;
  nowSeconds?: number;
}): boolean {
  const { rawBody, timestampHeader, signatureHeader, secret, maxSkewSeconds = 300 } = params;
  if (!secret || !timestampHeader || !signatureHeader || !signatureHeader.startsWith('sha256=')) return false;
  const ts = Number(timestampHeader);
  const now = params.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (!Number.isInteger(ts) || Math.abs(now - ts) > maxSkewSeconds) return false;
  const expected = createHmac('sha256', secret).update(`${timestampHeader}.${rawBody}`).digest('hex');
  const provided = signatureHeader.slice('sha256='.length);
  if (expected.length !== provided.length || !/^[a-f0-9]+$/i.test(provided)) return false;
  return timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(provided, 'hex'));
}

export interface MetrikaWebhookEvent {
  version: number;
  id: string;
  event: 'batch.published' | 'pick.resolved' | 'webhook.test' | string;
  occurredAt: string;
  data: {
    batchId?: string;
    pickId?: string;
    status?: string;
    /** A string or { home, away, decidedOnPenalties }; read it with scoreText(). */
    score?: unknown;
    [k: string]: unknown;
  };
}
