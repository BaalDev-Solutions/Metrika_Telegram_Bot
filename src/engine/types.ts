/**
 * Prediction engine contract. Metrika is one implementation; any other engine
 * (a mock, another model, a CSV) plugs in by implementing PredictionEngine.
 */

export type PickStatus = 'open' | 'live' | 'won' | 'lost' | 'void';

export interface Operator {
  id: string;
  name: string;
  affiliateUrl: string;
  shortUrl?: string;
}

export interface Pick {
  id: string;
  sport: string;
  league: string;
  market: string; // e.g. "Both to score"
  selection: string; // e.g. "Yes"
  homeTeam: string;
  awayTeam: string;
  kickoffAt: string; // ISO date
  odds: number;
  confidence: number; // 0-100
  stakePct: number; // e.g. 1.5 = 1.5%
  operator: Operator;
  analysis: string;
  status: PickStatus;
  score?: string;
  /** After this moment the pick must not be published (Metrika: kickoff − lead time). */
  expiresAt?: string;
  marketFamily?: string;
  /** The batch the engine generated this pick in, when it says so. */
  batchId?: string;
  /** Combo products: the selections. `odds` is then the combined odds. */
  legs?: Pick[];
}

export interface Batch {
  id: string;
  generatedAt: string;
  nextGenerationAt?: string;
  picks: Pick[];
}

export interface Resolution {
  pickId: string;
  status: Exclude<PickStatus, 'open' | 'live'>;
  score?: string;
}

export interface EngineRecord {
  /** How many settled picks it covers. */
  settled: number;
  wins: number;
  losses: number;
  hitRate: number; // 0-100
  roiPct?: number;
  winStreak?: number;
}

export interface PredictionEngine {
  readonly name: string;
  /** Latest batch of picks, or null if none is available. */
  getLatestBatch(): Promise<Batch | null>;
  /** Current state of one pick (used to poll for results). */
  getPick(pickId: string, lang?: string): Promise<Pick | null>;
  /** Every pick that can still be bet on, from any batch (not only the latest), when the engine lists them. */
  getOpenPicks?(): Promise<Pick[]>;
  /** The engine's own verified record over its latest picks (shown to newcomers). */
  getRecord?(): Promise<EngineRecord | null>;
  /** Ready-made combos (doubles, trebles) from the engine, when it has them. */
  getCombos?(): Promise<Pick[]>;
  /** Official pick card image (PNG), when the engine provides one. */
  getCardImage?(pickId: string, lang: string): Promise<Buffer | null>;
  /** Verified winner ticket image (PNG), only for won picks. */
  getTicketImage?(pickId: string, lang: string): Promise<Buffer | null>;
}
