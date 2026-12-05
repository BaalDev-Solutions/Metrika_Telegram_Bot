import 'dotenv/config';

function num(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  if (Number.isNaN(value)) throw new Error(`${name} must be a number, got "${raw}"`);
  return value;
}

export const config = {
  telegramToken: process.env.TELEGRAM_BOT_TOKEN ?? '',
  adminIds: (process.env.ADMIN_IDS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map(Number),
  engine: (process.env.ENGINE ?? 'mock') as 'mock' | 'metrika',
  metrikaApiUrl: process.env.METRIKA_API_URL ?? '',
  metrikaApiKey: process.env.METRIKA_API_KEY ?? '',
  dbPath: process.env.DB_PATH ?? 'data/publisher.db',
  minOdds: num('MIN_ODDS', 1.4),
  picksPerBatch: num('PICKS_PER_BATCH', 3),
  summaryMinRun: num('SUMMARY_MIN_RUN', 4),
  summaryWindow: num('SUMMARY_WINDOW', 18),
  /** Adds Win | Loss buttons under each pick so results can be simulated by hand. */
  simulation: (process.env.SIMULATION ?? ((process.env.ENGINE ?? 'mock') === 'mock' ? 'true' : 'false')) === 'true',
  offerCap: num('OFFER_CAP', 100),
  offerMinutes: num('OFFER_MINUTES', 120),
  warmupDelaySec: num('WARMUP_DELAY_SEC', 4),
  /** Sale follow-ups in minutes. Fast mode (testing) uses seconds instead. */
  followupsFast: (process.env.FOLLOWUPS_FAST ?? 'false') === 'true',
  followupInterestMin: num('FOLLOWUP_INTEREST_MIN', 10),
  followupRecordMin: num('FOLLOWUP_RECORD_MIN', 30),
  followupExpiringMin: num('FOLLOWUP_EXPIRING_MIN', 30),
  payments: (process.env.PAYMENTS ?? 'simulated') as 'simulated' | 'kunfupay',
  kunfupayApiUrl: process.env.KUNFUPAY_API_URL ?? 'https://api.kunfupay.com',
  kunfupayApiKey: process.env.KUNFUPAY_API_KEY ?? '',
  kunfupayWebhookSecret: process.env.KUNFUPAY_WEBHOOK_SECRET ?? '',
  webhookPort: num('WEBHOOK_PORT', 8787),
  metrikaUrl: process.env.METRIKA_URL ?? 'https://www.metrika.tips/dashboard/picks-explorer',
};

export function isAdmin(userId: number): boolean {
  return config.adminIds.length === 0 || config.adminIds.includes(userId);
}
