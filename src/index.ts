import { config } from './config.js';
import { openDb } from './db/index.js';
import { Repo } from './db/repo.js';
import { MockEngine, createEngine } from './engine/index.js';
import { Sales } from './core/sales.js';
import { PRODUCTS } from './core/products.js';
import { SimulatedPayments } from './payments/index.js';
import { Publisher, type Sender } from './core/publisher.js';
import { createTelegramBot } from './telegram/bot.js';

if (!config.telegramToken) {
  console.error('TELEGRAM_BOT_TOKEN is missing. Copy .env.example to .env and fill it in.');
  process.exit(1);
}

const repo = new Repo(openDb(config.dbPath));
const engine = createEngine();

const placeholder: Sender = {
  sendPick: async () => 0,
  sendResult: async () => 0,
  sendSummary: async () => 0,
  sendOffer: async () => 0,
  sendText: async () => 0,
};
const publisher = new Publisher(repo, engine, placeholder, {
  minOdds: config.minOdds,
  picksPerBatch: config.picksPerBatch,
  minLeadMinutes: 30,
  summaryMinRun: config.summaryMinRun,
  summaryWindow: config.summaryWindow,
});

const { bot, sender, setSales } = createTelegramBot({
  token: config.telegramToken,
  simulation: config.simulation,
  repo,
  publisher,
  engine,
  metrikaUrl: config.metrikaUrl,
});
publisher.setSender(sender);
publisher.productOf = (id) => PRODUCTS[id as keyof typeof PRODUCTS];

// Paid products are built from fresh picks: the mock makes new ones, Metrika uses its latest batch.
const candidates = async () =>
  engine instanceof MockEngine ? engine.generatePicks(12) : ((await engine.getLatestBatch())?.picks ?? []);
const sales = new Sales(repo, publisher, sender, new SimulatedPayments(), candidates, {
  triggerRun: config.summaryMinRun,
  offerCap: config.offerCap,
  offerMinutes: config.offerMinutes,
  warmupDelayMs: config.warmupDelaySec * 1000,
});
publisher.setListener(sales);
setSales(sales);

await bot.api.setMyCommands([
  { command: 'start', description: 'Choose language and get picks' },
  { command: 'stats', description: 'Latest stats' },
  { command: 'subscription', description: 'Your plan' },
  { command: 'stop', description: 'Stop receiving picks' },
  ...(config.simulation ? [{ command: 'sim', description: 'Simulation: next pick' }] : []),
  { command: 'help', description: 'All commands' },
]);

// With a real engine, check for new batches and results every 5 minutes.
if (config.engine !== 'mock') {
  setInterval(() => {
    publisher.publishLatest().catch((e) => console.error('publish failed', e));
    publisher.pollResults().catch((e) => console.error('poll failed', e));
  }, 5 * 60_000);
}

process.once('SIGINT', () => bot.stop());
process.once('SIGTERM', () => bot.stop());

console.log(`Metrika Publisher running (engine: ${engine.name}, db: ${config.dbPath})`);
await bot.start({ onStart: (me) => console.log(`Bot @${me.username} is polling`) });
