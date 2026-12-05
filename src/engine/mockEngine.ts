import { randomUUID } from 'node:crypto';
import type { Batch, Pick, PredictionEngine, Resolution } from './types.js';

/**
 * Local engine for testing. Generates realistic-looking batches and lets an admin
 * resolve picks by hand, so the whole bot flow can be tried without Metrika.
 */

const MATCHES: Array<[string, string, string]> = [
  ['England FA Cup', 'York City', 'Carlisle United'],
  ['Netherlands Eredivisie', 'Willem II', 'Feyenoord'],
  ['Switzerland Super League', 'Vaduz', 'Young Boys'],
  ['Ecuador Serie A', 'Manta FC', 'Mushuc Runa SC'],
  ['Spain LaLiga', 'Getafe', 'Sevilla'],
  ['Italy Serie A', 'Torino', 'Bologna'],
  ['France Ligue 1', 'Lens', 'Nantes'],
  ['Germany Bundesliga', 'Mainz', 'Freiburg'],
  ['Portugal Primeira Liga', 'Braga', 'Vitoria SC'],
];

const MARKETS: Array<[string, string[]]> = [
  ['Goals', ['Under 3.5', 'Over 1.5', 'Under 4.5', 'Over 2.5']],
  ['Both to score', ['Yes', 'No']],
  ['Corners', ['Under 10.5', 'Over 8.5']],
  ['Match result', ['Home win', 'Away win', 'Draw or away']],
];

const OPERATORS = [
  { id: 'bet365', name: 'bet365', affiliateUrl: 'https://www.bet365.com/', shortUrl: 'https://mtrk.link/b365' },
  { id: 'betfair', name: 'Betfair', affiliateUrl: 'https://www.betfair.com/', shortUrl: 'https://mtrk.link/bf' },
  { id: 'betway', name: 'Betway', affiliateUrl: 'https://www.betway.com/', shortUrl: 'https://mtrk.link/bw' },
  { id: 'novibet', name: 'Novibet', affiliateUrl: 'https://www.novibet.com/', shortUrl: 'https://mtrk.link/nv' },
];

function pickOne<T>(items: T[]): T {
  return items[Math.floor(Math.random() * items.length)]!;
}

function round(n: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round(n * f) / f;
}

export class MockEngine implements PredictionEngine {
  readonly name = 'mock';
  private picks = new Map<string, Pick>();
  private latest: Batch | null = null;

  /** Creates a new batch of `size` picks (some below 1.40 so the filter is exercised). */
  generateBatch(size = 8): Batch {
    const now = Date.now();
    const picks = this.generatePicks(size);
    this.latest = {
      id: `batch-${new Date(now).toISOString().slice(0, 16)}-${randomUUID().slice(0, 4)}`,
      generatedAt: new Date(now).toISOString(),
      nextGenerationAt: new Date(now + 6 * 3600_000).toISOString(),
      picks,
    };
    return this.latest;
  }

  /** Fresh picks that are not part of the latest batch (used to build paid products). */
  generatePicks(size: number): Pick[] {
    const now = Date.now();
    return Array.from({ length: size }, (_, i) => {
      const [league, homeTeam, awayTeam] = pickOne(MATCHES);
      const [market, selections] = pickOne(MARKETS);
      const selection = pickOne(selections);
      const odds = round(1.2 + Math.random() * 1.3, 2);
      const pick: Pick = {
        id: `mock-${randomUUID().slice(0, 8)}`,
        sport: 'football',
        league,
        market,
        selection,
        homeTeam,
        awayTeam,
        kickoffAt: new Date(now + (2 + i) * 3600_000).toISOString(),
        odds,
        confidence: round(55 + Math.random() * 30, 1),
        stakePct: pickOne([1, 1, 1.5, 2]),
        operator: pickOne(OPERATORS),
        analysis: `${homeTeam} and ${awayTeam} meet in ${league}. Recent form and head-to-head data support ${market.toLowerCase()}: ${selection.toLowerCase()}.`,
        status: 'open',
      };
      this.picks.set(pick.id, pick);
      return pick;
    });
  }

  async getLatestBatch(): Promise<Batch | null> {
    return this.latest;
  }

  async getPick(pickId: string): Promise<Pick | null> {
    return this.picks.get(pickId) ?? null;
  }

  /** Manually resolve a pick (admin testing). Picks from a previous run are restored from the DB snapshot by the caller. */
  resolve(res: Resolution): void {
    const pick = this.picks.get(res.pickId);
    if (pick) {
      pick.status = res.status;
      pick.score = res.score;
    }
  }
}
