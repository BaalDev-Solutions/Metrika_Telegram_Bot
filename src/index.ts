import { run } from '@grammyjs/runner';
import { createHash } from 'node:crypto';
import { dirname } from 'node:path';
import { config } from './config.js';
import { openDb } from './db/index.js';
import { ClaudeDrafter, supportAgentConfigured } from './core/supportAgent.js';
import { SubscriptionManager } from './core/subscriptions.js';
import { Retention } from './core/retention.js';
import { Ops } from './core/ops.js';
import { Alerter, alertOnErrors, diskAlert, diskUsage, storageAlert } from './core/alerts.js';
import { botDescription, botShortDescription, commandMenu, setUtmBot } from './telegram/templates.js';
import { recapCardPng } from './images/recapCard.js';
import { getPlan } from './core/plans.js';
import { Repo } from './db/repo.js';
import { MockEngine, createEngine } from './engine/index.js';
import { Sales } from './core/sales.js';
import { AdminStats } from './core/adminStats.js';
import { getProduct } from './core/products.js';
import { KunfupayPayments, SimulatedPayments } from './payments/index.js';
import { KunfupayClient } from './payments/kunfupay.js';
import { streakCardPng } from './images/streakCard.js';
import { kunfupayWebhookHandler } from './payments/webhookServer.js';
import { startWebhookServer, type ReadHandler, type WebhookHandler } from './webhooks.js';
import { ticketExportHandler } from './export.js';
import { memberImportHandler } from './import.js';
import { ownerApi } from './ownerApi.js';
import { goHandler } from './links.js';
import { refreshFunnel } from './core/funnel.js';
import { metrikaWebhookHandler } from './engine/metrikaWebhook.js';
import { Publisher, type Sender } from './core/publisher.js';
import { createTelegramBot } from './telegram/bot.js';

if (!config.telegramToken) {
  console.error('TELEGRAM_BOT_TOKEN is missing. Copy .env.example to .env and fill it in.');
  process.exit(1);
}

const db = openDb(config.dbPath);
const repo = new Repo(db);
// Everything logged while test buttons or simulated payments are on is flagged as test data.
repo.testMode = config.simulation || config.payments === 'simulated';
// The owners' own accounts never teach the sales tests.
repo.learningExcluded = config.adminIds.map(String);
const engine = createEngine();

const placeholder: Sender = {
  sendPick: async () => 0,
  sendResult: async () => 0,
  sendSummary: async () => 0,
  sendOffer: async () => 0,
  sendImage: async () => 0,
  sendPlans: async () => 0,
  sendShareable: async () => 0,
  sendText: async () => 0,
};
const publisher = new Publisher(repo, engine, placeholder, {
  minOdds: config.minOdds,
  picksPerBatch: config.picksPerBatch,
  randomPerMember: config.randomPicksPerMember,
  groupSize: config.groupSize || undefined,
  minLeadMinutes: 30,
  summaryMinRun: config.summaryMinRun,
  summaryWindow: config.summaryWindow,
  lossHoldHours: config.lossHoldHours,
  freeLimits: { maxOpen: config.freePicksMaxOpen, waitForResults: config.freePicksWaitForResults, perDay: config.freePicksPerDay || undefined },
});

const adminStats = new AdminStats(db);
const { bot, sender, channelSender, activation, welcomeOwed, setSales, setSubscriptions, setRetention } = createTelegramBot({
  token: config.telegramToken,
  stats: adminStats,
  runtime: { engine: engine.name, payments: config.payments, simulation: config.simulation, dbPath: config.dbPath, startedAt: Date.now() },
  simulation: config.simulation,
  repo,
  publisher,
  engine,
  metrikaUrl: config.metrikaUrl,
  // Support agent: drafts answers to tickets for the owners to approve. Off unless SUPPORT_AI_DRAFTS=true
  // AND a key is set: a key alone never turns on a paid AI call.
  supportDrafter: config.supportAiDrafts && supportAgentConfigured() ? new ClaudeDrafter() : null,
});
if (config.supportAiDrafts && !supportAgentConfigured()) console.warn('SUPPORT_AI_DRAFTS is on but ANTHROPIC_API_KEY is not set: tickets arrive without drafted answers.');
publisher.setSender(sender);
// Public results channel: on when CHANNEL_ID is set (the bot must be an admin of the channel).
if (config.channelId) publisher.setChannel(channelSender);
else console.warn('CHANNEL_ID is not set: no public results channel.');
publisher.productOf = (id) => getProduct(id);

// Paid products are built from fresh picks: the mock makes new ones, Metrika uses its latest batch.
const candidates = async () =>
  engine instanceof MockEngine ? engine.generatePicks(12) : ((await engine.getLatestBatch())?.picks ?? []);
// Payments: simulated by default; Kunfupay when PAYMENTS=kunfupay.
const webhookRoutes: Record<string, WebhookHandler> = {};
let kunfupay: KunfupayPayments | undefined;
if (config.payments === 'kunfupay') {
  kunfupay = new KunfupayPayments(new KunfupayClient(config.kunfupayApiKey, config.kunfupayApiUrl), repo, {
    productDescription: (offer) => `Metrika ${getProduct(offer.product_id)?.name ?? getPlan(offer.product_id)?.label ?? offer.product_id}`,
    storeId: config.kunfupayStoreId || undefined,
    // After paying, back to the chat of the bot that is running (t.me/<its username>): no setting needed,
    // and it stays right when the token changes. Sent to Kunfupay with each checkout.
    successUrl: () => {
      try {
        return `https://t.me/${bot.botInfo.username}`;
      } catch {
        return undefined; // not connected to Telegram yet
      }
    },
    subscription: {
      productId: config.kunfupaySubProductId,
      planIds: { 'premium-week': config.kunfupaySubWeeklyPlanId, 'premium-month': config.kunfupaySubMonthlyPlanId },
    },
  });
  if (!config.kunfupaySubProductId) console.warn('KUNFUPAY_SUB_* not set: weekly/monthly Premium cannot be sold (run pnpm kunfupay:setup).');
}
const payments = kunfupay ?? new SimulatedPayments(repo);
const sales = new Sales(repo, publisher, sender, payments, candidates, {
  triggerRun: config.saleTriggerRun,
  bettorsOnly: config.sellToBettorsOnly,
  referralsPerGift: config.referralsPerGift,
  offerCap: config.offerCap,
  offerMinutes: config.offerMinutes,
  warmupDelayMs: config.warmupDelaySec * 1000,
  timeUnitMs: config.fastTime ? 1000 : 60_000,
}, { streak: streakCardPng }, async () => (engine.getCombos ? engine.getCombos() : []));
/** A message to every owner (ADMIN_IDS): alerts and reports. */
const alertOwners = async (html: string) => {
  for (const id of config.adminIds) await bot.api.sendMessage(id, html, { parse_mode: 'HTML' }).catch(() => undefined);
};
// Problems reach the owners in Telegram, not only the host's logs (owner, 2026-12-11):
//  - the bot cannot save: all sending stops until it can, and they are told when it starts and ends;
//  - the disk is 80% full, and again at 90%;
//  - any error the bot logs, once, and again every 30 minutes while it goes on.
sales.notifyOwners = alertOwners; // every guarantee sent (pnpm bot guarantees lists them all)
const alerter = new Alerter(alertOwners);
alertOnErrors(alerter);
const dataDisk = () => diskUsage(dirname(config.dbPath));
publisher.onStorage = (state, detail) => alerter.urgent(storageAlert(state, detail, dataDisk()));
const checkDisk = () => {
  const alert = diskAlert(dataDisk());
  if (alert) alerter.problem(alert.key, alert.html, 12 * 3_600_000);
};
setInterval(checkDisk, 10 * 60_000);
setTimeout(checkDisk, 15_000);
// Retention: weekly recap (Mondays 09:00 UTC) and one win-back after 7 silent days. Checked every 10 minutes.
const retention = new Retention(repo, publisher, sender, { recap: recapCardPng });
setRetention(retention);
let retaining = false;
const retentionTick = async () => {
  if (retaining) return; // one run at a time: a long Monday run never overlaps the next tick
  retaining = true;
  try {
    const recaps = await retention.runWeeklyRecaps();
    const back = await retention.runWinBack();
    if (recaps || back) console.log(`retention: ${recaps} weekly recap(s), ${back} win-back(s)`);
  } finally {
    retaining = false;
  }
};
setInterval(() => retentionTick().catch((e) => console.error('retention failed', e)), 10 * 60_000);
// Owners: daily report at 08:00 UTC and alerts for paid picks that wait too long. Checked every 10 minutes.
const ops = new Ops(repo, adminStats, alertOwners);
setInterval(() => ops.tick().catch((e) => console.error('ops failed', e)), 10 * 60_000);
setTimeout(() => ops.tick().catch((e) => console.error('ops failed', e)), 20_000);
// Recurring Premium: provider events (webhooks, polling, simulator) → access and messages.
const subscriptions = new SubscriptionManager(repo, sales, payments, alertOwners);
payments.setOnSubscriptionEvent((ev) => subscriptions.handle(ev));
setSubscriptions(subscriptions);
// Nobody stays stuck after a restart; then run durable jobs and follow-ups every 2 seconds.
const unstuck = sales.recoverStuck();
if (unstuck) console.log(`recovered ${unstuck} stuck user(s)`);
let working = false;
setInterval(async () => {
  if (working) return; // one run at a time
  working = true;
  try {
    await sales.processJobs();
    await sales.processFollowups();
  } catch (e) {
    console.error('jobs failed', e);
  } finally {
    working = false;
  }
}, 2_000);
// Catch-up for sends cut short by a crash or restart (picks and result replies), every minute.
let reconciling = false;
const reconcile = async () => {
  if (reconciling) return; // one run at a time: two overlapping runs could post the same pick twice
  reconciling = true;
  try {
    const r = await publisher.reconcile();
    if (r.picks || r.results) console.log('reconciled', r);
  } catch (e) {
    console.error('reconcile failed', e);
  } finally {
    reconciling = false;
  }
};
setInterval(reconcile, 60_000);
setTimeout(reconcile, 5_000);
// Every member's funnel stage, worked out again every 10 minutes (and whenever an owner opens /funnel).
const funnel = () => {
  try {
    refreshFunnel(repo);
  } catch (e) {
    console.error('funnel refresh failed', e instanceof Error ? e.message : e);
  }
};
setInterval(funnel, 10 * 60_000);
setTimeout(funnel, 30_000);
// Welcomes that were cut short (a flow that waited for an answer that never came): sent once, a minute after start.
setTimeout(() => void welcomeOwed().then((n) => n && console.log(`owed welcomes sent: ${n}`)).catch((e) => console.error('owed welcomes failed', e)), 60_000);
publisher.setListener(sales);
if (kunfupay) {
  const kp = kunfupay;
  kp.setOnPaid(async (subscriberId, offerId, ref) => {
    const sub = repo.getSubscriberById(subscriberId);
    if (sub) await sales.confirmPurchase(sub, offerId, ref, { paid: true });
  });
  // Polling fallback every 30 s (Kunfupay allows 60 requests/min per endpoint).
  setInterval(() => kp.pollPending().catch((e) => console.error('Kunfupay poll failed', e)), 30_000);
  // Subscriptions: unpaid checkouts and agreements near their renewal, every minute (webhook fallback).
  setInterval(() => kp.pollRecurring().catch((e) => console.error('Kunfupay subscription poll failed', e)), 60_000);
  if (config.kunfupayWebhookSecret) webhookRoutes['/webhooks/kunfupay'] = kunfupayWebhookHandler(config.kunfupayWebhookSecret, kp);
  else {
    // No signing secret yet (the webhook is being set up): answer 200 so Kunfupay can save and
    // test the URL, but act on nothing; unsigned events can't be trusted. Polling covers payments.
    webhookRoutes['/webhooks/kunfupay'] = async (_raw, headers) => {
      console.log(`Kunfupay webhook received but ignored: set KUNFUPAY_WEBHOOK_SECRET (signed: ${!!headers['x-webhook-signature']})`);
      return { status: 200, body: { received: true, processed: false } };
    };
  }
}
setSales(sales);

// Command menu: English by default, Spanish for Telegram apps in Spanish; a member's own choice
// of language overrides both for their chat (set when they choose it).
// Who the bot is (getMe): its username tags every metrika.tips link (utm_campaign), so Metrika's
// analytics tell this bot's visits and signups from any other bot's.
await bot.init();
setUtmBot(bot.botInfo.username);
await bot.api.setMyCommands(commandMenu('en', config.simulation));
await bot.api.setMyCommands(commandMenu('es', config.simulation), { language_code: 'es' });
// What visitors see before pressing Start, and on the bot's profile. Not fatal if Telegram refuses.
for (const [l, opts] of [['en', undefined], ['es', { language_code: 'es' }]] as const) {
  await bot.api.setMyDescription(botDescription(l), opts).catch((e) => console.warn('description not set', e instanceof Error ? e.message : e));
  await bot.api.setMyShortDescription(botShortDescription(l), opts).catch((e) => console.warn('short description not set', e instanceof Error ? e.message : e));
}
// Members who chose a language themselves have a menu of their own: refresh it when the menu changes.
// Only then, and in the background: one call per member at every start would keep a bot with
// tens of thousands of members from starting for many minutes.
const menuVersion = createHash('sha1').update(JSON.stringify([commandMenu('en', config.simulation), commandMenu('es', config.simulation)])).digest('hex');
if (repo.getMeta('menu_version') !== menuVersion) {
  void (async () => {
    for (const u of repo.membersWithOwnMenu()) {
      await bot.api
        .setMyCommands(commandMenu(u.language === 'es' ? 'es' : 'en', config.simulation), { scope: { type: 'chat', chat_id: Number(u.external_id) } })
        .catch(() => undefined);
      await new Promise((r) => setTimeout(r, 50)); // at most 20 a second, behind everything else
    }
    repo.setMeta('menu_version', menuVersion);
  })();
}
if (config.adminIds.length === 0) console.warn('ADMIN_IDS is empty: /admin is disabled and the test commands are open to everybody.');

// Metrika webhooks (batch.published, pick.resolved) when a signing secret is set.
if (config.engine === 'metrika' && config.metrikaWebhookSecret) {
  webhookRoutes['/webhooks/metrika'] = metrikaWebhookHandler(config.metrikaWebhookSecret, repo, publisher);
}
// Always started: a hosted web service must listen on its port, and /healthz answers the host's check.
// The owners' own tools, only with EXPORT_TOKEN: the daily ticket review (`pnpm tickets`) and the member import.
const readRoutes: Record<string, ReadHandler> = {};
if (config.exportToken) {
  readRoutes['/export/tickets'] = ticketExportHandler(config.exportToken, repo, config.adminIds);
  // Members who started this Telegram bot before (ManyChat), added silently (`pnpm import:members`).
  webhookRoutes['/import/members'] = memberImportHandler(config.exportToken, repo);
  // Taps on link buttons, counted per member and sent on (links only go through here with LINK_BASE_URL set).
  readRoutes['/go'] = goHandler(config.exportToken, repo);
  // Following and steering the bot from outside Telegram (`pnpm bot …`): numbers and the pause switches.
  const owner = ownerApi(config.exportToken, { repo, stats: adminStats, publisher, activation: () => activation, botUsername: () => bot.botInfo.username ?? '', disk: dataDisk });
  Object.assign(readRoutes, owner.reads);
  Object.assign(webhookRoutes, owner.writes);
}
startWebhookServer(config.webhookPort, webhookRoutes, readRoutes);

// With a real engine, check for new batches and results now and every 5 minutes (fallback for webhooks).
if (config.engine !== 'mock') {
  const tick = () => {
    publisher
      .publishLatest()
      .then((r) => r.selected.length && console.log(`published ${r.selected.length} picks from ${r.batchId}: ${r.deliveries} deliveries`))
      // Then the open picks of earlier batches that were never published (bot off, batch replaced).
      .then(() => publisher.publishMissed())
      .then((r) => r.published.length && console.log(`published ${r.published.length} picks from earlier batches: ${r.deliveries} deliveries`))
      .catch((e) => console.error('publish failed', e instanceof Error ? e.message : e));
    publisher.pollResults().catch((e) => console.error('poll failed', e instanceof Error ? e.message : e));
  };
  setTimeout(tick, 3_000); // after the bot has started
  setInterval(tick, 5 * 60_000);
}



console.log(`Metrika Publisher running (engine: ${engine.name}, payments: ${payments.name}, db: ${config.dbPath})`);
// Updates of different members are handled side by side (one slow answer no longer keeps everybody
// waiting); those of one chat stay in order (`sequentialize` in telegram/bot.ts).
const runner = run(bot);
const stop = () => void (runner.isRunning() && runner.stop());
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
console.log(`Bot @${bot.botInfo.username} is polling`);
// Every start is told to the owners: after a deploy it is expected, without one the bot stopped on its own.
const version = process.env.RENDER_GIT_COMMIT?.slice(0, 7);
void alertOwners(`🔄 <b>Bot started</b>${version ? ` · version ${version}` : ''}\nIf nobody deployed just now, it stopped on its own: see Render → Events.`);
await runner.task();
