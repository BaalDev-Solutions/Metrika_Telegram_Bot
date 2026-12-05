import type { Batch, Pick, PredictionEngine } from './types.js';

/**
 * Metrika API client. The endpoint paths follow the blueprint and are placeholders
 * until we confirm them against Metrika's existing API (Norman's repository).
 * Response mapping lives in toPick() so only that function changes when the real
 * shape is known.
 */
export class MetrikaEngine implements PredictionEngine {
  readonly name = 'metrika';

  constructor(
    private readonly baseUrl: string,
    private readonly apiKey: string,
  ) {
    if (!baseUrl) throw new Error('METRIKA_API_URL is required when ENGINE=metrika');
  }

  private async get<T>(path: string): Promise<T | null> {
    const res = await fetch(new URL(path, this.baseUrl), {
      headers: { Authorization: `Bearer ${this.apiKey}`, Accept: 'application/json' },
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Metrika API ${path} failed: ${res.status} ${res.statusText}`);
    return (await res.json()) as T;
  }

  async getLatestBatch(): Promise<Batch | null> {
    const batch = await this.get<{ batchId: string; generatedAt: string; nextGenerationAt?: string }>(
      '/api/v1/picks/batches/latest',
    );
    if (!batch) return null;
    const picks = await this.get<unknown[]>(`/api/v1/picks?batchId=${encodeURIComponent(batch.batchId)}&status=active`);
    return {
      id: batch.batchId,
      generatedAt: batch.generatedAt,
      nextGenerationAt: batch.nextGenerationAt,
      picks: (picks ?? []).map(toPick),
    };
  }

  async getPick(pickId: string): Promise<Pick | null> {
    const raw = await this.get<unknown>(`/api/v1/picks/${encodeURIComponent(pickId)}`);
    return raw ? toPick(raw) : null;
  }
}

// TODO: adjust to Metrika's real response shape.
function toPick(raw: unknown): Pick {
  const r = raw as Record<string, any>;
  return {
    id: String(r.id),
    sport: r.sport,
    league: r.league,
    market: r.market,
    selection: r.selection,
    homeTeam: r.homeTeam,
    awayTeam: r.awayTeam,
    kickoffAt: r.kickoffAt,
    odds: Number(r.odds),
    confidence: Number(r.confidence),
    stakePct: Number(r.stakePct),
    operator: r.operator,
    analysis: typeof r.analysis === 'string' ? r.analysis : (r.analysis?.en ?? ''),
    status: r.status,
    score: r.score,
  };
}
