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
  metrikaApiUrl: process.env.METRIKA_API_URL || 'https://www.metrika.tips',
  /** Bearer mka_… from metrika.tips/admin?tab=api-integrations. Never commit it. */
  metrikaApiToken: process.env.METRIKA_API_TOKEN ?? '',
  /** Signing secret of the Metrika webhook (same admin page). Empty = polling only. */
  metrikaWebhookSecret: process.env.METRIKA_WEBHOOK_SECRET ?? '',
  /** Language requested from Metrika for analysis, cards and tickets. */
  metrikaLang: process.env.METRIKA_LANG ?? 'en',
  dbPath: process.env.DB_PATH ?? 'data/publisher.db',
  /**
   * Public address of the bot's web server, to count taps on link buttons (links go through it and on to
   * metrika.tips). Empty = links go direct and are not counted. Members see this address when they tap.
   */
  linkBaseUrl: process.env.LINK_BASE_URL ?? '',
  /** Bearer token for GET /export/tickets (the daily ticket review, `pnpm tickets`). Empty = no export. Never commit it. */
  exportToken: process.env.EXPORT_TOKEN ?? '',
  minOdds: num('MIN_ODDS', 1.4),
  picksPerBatch: num('PICKS_PER_BATCH', 2),
  /** Each member without Premium gets PICKS_PER_BATCH picks of the batch chosen at random (a different set per member). */
  randomPicksPerMember: (process.env.RANDOM_PICKS_PER_MEMBER ?? 'true') === 'true',
  /** Members per group: everyone in a group gets the same picks of a batch (0 = no groups, a different set per member). */
  groupSize: num('GROUP_SIZE', 5000),
  /** Friends who must join with a member's link for one free STAKE 10. */
  referralsPerGift: num('REFERRALS_PER_GIFT', 3),
  /** Public results channel (@name or -100… id) the bot is admin of; empty = off. */
  channelId: process.env.CHANNEL_ID ?? '',
  /** Language of the channel posts (en or es). */
  channelLang: process.env.CHANNEL_LANG ?? 'en',
  summaryMinRun: num('SUMMARY_MIN_RUN', 4),
  /** The user's own win run that starts a sale. */
  saleTriggerRun: num('SALE_TRIGGER_RUN', 3),
  /** The sale goes only to members who have shown they bet; the others get a push to bet first. */
  sellToBettorsOnly: (process.env.SELL_TO_BETTORS_ONLY ?? 'true') === 'true',
  summaryWindow: num('SUMMARY_WINDOW', 18),
  /** Free members never hold more than this many free picks without a result. */
  freePicksMaxOpen: num('FREE_PICKS_MAX_OPEN', 3),
  /** Free members get at most this many free picks a day (UTC), however many batches arrive. 0 = no daily limit. */
  freePicksPerDay: num('FREE_PICKS_PER_DAY', 2),
  /** true = no new free pick while any pick of theirs is still open. */
  freePicksWaitForResults: (process.env.FREE_PICKS_WAIT_FOR_RESULTS ?? 'true') === 'true',
  /** A loss waits up to this long for a win, a draw or a new pick to follow it (0 = no wait). */
  lossHoldHours: num('LOSS_HOLD_HOURS', 6),
  /** Adds Win | Loss buttons under each pick so results can be simulated by hand. */
  /** AI drafts of support answers. Off by default: the only paid AI call in the bot. */
  supportAiDrafts: process.env.SUPPORT_AI_DRAFTS === 'true',
  simulation: (process.env.SIMULATION ?? ((process.env.ENGINE ?? 'mock') === 'mock' ? 'true' : 'false')) === 'true',
  offerCap: num('OFFER_CAP', 100),
  offerMinutes: num('OFFER_MINUTES', 120),
  warmupDelaySec: num('WARMUP_DELAY_SEC', 4),
  /** Testing: offer duration and follow-up timings run in seconds instead of minutes. */
  fastTime: (process.env.FAST_TIME ?? 'false') === 'true',
  payments: (process.env.PAYMENTS ?? 'simulated') as 'simulated' | 'kunfupay',
  kunfupayApiUrl: process.env.KUNFUPAY_API_URL ?? 'https://api.kunfupay.com',
  kunfupayApiKey: process.env.KUNFUPAY_API_KEY ?? '',
  kunfupayWebhookSecret: process.env.KUNFUPAY_WEBHOOK_SECRET ?? '',
  /** Recurring Premium: the Kunfupay subscription product and its plan ids (from `pnpm kunfupay:setup`). */
  /** Store that sells Metrika (EUR): one-time payments use it; the subscription product lives in it. */
  kunfupayStoreId: process.env.KUNFUPAY_SUB_STORE_ID ?? '',
  /** Where buyers land after paying: back to the bot. */
  kunfupaySubProductId: process.env.KUNFUPAY_SUB_PRODUCT_ID ?? '',
  kunfupaySubWeeklyPlanId: process.env.KUNFUPAY_SUB_WEEKLY_PLAN_ID ?? '',
  kunfupaySubMonthlyPlanId: process.env.KUNFUPAY_SUB_MONTHLY_PLAN_ID ?? '',
  // Hosts such as Render give the port to listen on in PORT.
  webhookPort: Number(process.env.PORT) || num('WEBHOOK_PORT', 8787),
  metrikaUrl: process.env.METRIKA_URL ?? 'https://www.metrika.tips/dashboard/picks-explorer',
};

/**
 * Owners of the admin panel (/admin and its controls). Unlike the test commands, this is
 * never open to everybody: the user id must be listed in ADMIN_IDS.
 */
export function isOwner(userId: number | undefined): boolean {
  return userId !== undefined && config.adminIds.includes(userId);
}

export function isAdmin(userId: number): boolean {
  return config.adminIds.length === 0 || config.adminIds.includes(userId);
}
