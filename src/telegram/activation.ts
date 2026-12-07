import { InlineKeyboard, type Bot } from 'grammy';
import { config, isOwner } from '../config.js';
import { ACTIVATION_PICKS, type Activation, type ActivationReport } from '../core/activation.js';
import type { Repo } from '../db/repo.js';

/** Waves by how recently ManyChat saw the member: the most active first. */
const WAVES = [
  { id: '30', days: 30, label: 'Last 30 days', count: (c: Counts) => c.d30 },
  { id: '90', days: 90, label: 'Last 90 days', count: (c: Counts) => c.d90 },
  { id: '365', days: 365, label: 'Last year', count: (c: Counts) => c.d365 },
  { id: 'all', days: null, label: 'Everyone', count: (c: Counts) => c.all },
] as const;
type Counts = ReturnType<Repo['activationCounts']>;

const fmt = (n: number) => n.toLocaleString('en-US');
/** About 4 messages per member at roughly 25 messages a second. */
const minutes = (members: number) => Math.max(1, Math.round((members * (1 + ACTIVATION_PICKS)) / 25 / 60));

/**
 * /activate (owners only): the panel to activate imported members wave by wave.
 * Shows how many are waiting and how many picks can be bet on now, previews the promo
 * to the owner, and sends a wave only after a second tap. The result comes as a message.
 */
export function registerActivation(bot: Bot, repo: Repo, activation: Activation, preview: (chatId: number, caption: string) => Promise<unknown>): void {
  const me = () => bot.botInfo.username ?? '';
  const panel = async () => {
    const username = me();
    const c = repo.activationCounts(username);
    const open = (await activation.eligiblePicks().catch(() => [])).length;
    const text = [
      `🚀 <b>ACTIVATION</b> · @${username}`,
      '',
      `Members imported from ManyChat: they started this bot before, so it can write to them, and have not pressed Start since the switch. Each gets the promo (Spanish clip, text, two buttons) and ${ACTIVATION_PICKS} picks, the same for each group of the wave, then picks in Spanish like everybody.`,
      '',
      `• Seen in the last 30 days: <b>${fmt(c.d30)}</b>`,
      `• Last 90 days: <b>${fmt(c.d90)}</b>`,
      `• Last year: <b>${fmt(c.d365)}</b>`,
      `• Everyone waiting: <b>${fmt(c.all)}</b>`,
      `Already activated: ${fmt(c.activated)}`,
      '',
      open >= ACTIVATION_PICKS
        ? `🎯 Picks that can be bet on now: <b>${open}</b>`
        : `⚠️ Only <b>${open}</b> pick${open === 1 ? '' : 's'} can be bet on now; a wave needs ${ACTIVATION_PICKS}. Wait for the next batch.`,
      ...(activation.running
        ? (() => {
            const p = activation.progress;
            return p
              ? ['', `⏳ <b>Wave running:</b> ${fmt(p.done)} of ${fmt(p.planned)} done · ${fmt(p.sent)} activated · ${fmt(p.blocked)} had blocked the bot · ${fmt(p.picks)} picks sent`]
              : ['', '⏳ A wave is running now.'];
          })()
        : []),
    ].join('\n');
    const kb = new InlineKeyboard().text('👀 Preview (sent to you)', 'actv:preview').row();
    if (open >= ACTIVATION_PICKS && !activation.running) {
      for (const w of WAVES) if (w.count(c) > 0) kb.text(`${w.label} · ${fmt(w.count(c))}`, `actv:ask:${w.id}`).row();
    }
    return { text, kb };
  };

  bot.command('activate', async (ctx) => {
    if (!isOwner(ctx.from?.id)) return;
    const p = await panel();
    await ctx.reply(p.text, { parse_mode: 'HTML', reply_markup: p.kb });
  });

  bot.callbackQuery('actv:preview', async (ctx) => {
    if (!isOwner(ctx.from.id)) return ctx.answerCallbackQuery('Admins only');
    await ctx.answerCallbackQuery('Sending the preview…');
    await preview(ctx.chat!.id, await activation.promo());
    await ctx.reply(`👆 That is the promo as members get it now (live record). ${ACTIVATION_PICKS} picks follow it.`);
  });

  bot.callbackQuery(/^actv:ask:(30|90|365|all)$/, async (ctx) => {
    if (!isOwner(ctx.from.id)) return ctx.answerCallbackQuery('Admins only');
    await ctx.answerCallbackQuery();
    const wave = WAVES.find((w) => w.id === ctx.match[1])!;
    const n = wave.count(repo.activationCounts(me()));
    await ctx.editMessageText(
      [
        `🚀 <b>Send to ${fmt(n)} members?</b> (${wave.label.toLowerCase()})`,
        '',
        `Each gets the promo and ${ACTIVATION_PICKS} picks: about ${minutes(n)} min in all.`,
        'Members who blocked the bot are marked and skipped. You get a report at the end.',
      ].join('\n'),
      { parse_mode: 'HTML', reply_markup: new InlineKeyboard().text(`✅ Send to ${fmt(n)}`, `actv:go:${wave.id}`).text('✖️ Cancel', 'actv:cancel') },
    );
  });

  bot.callbackQuery('actv:cancel', async (ctx) => {
    await ctx.answerCallbackQuery('Cancelled');
    await ctx.editMessageText('Activation cancelled. Nothing was sent.').catch(() => undefined);
  });

  bot.callbackQuery(/^actv:go:(30|90|365|all)$/, async (ctx) => {
    if (!isOwner(ctx.from.id)) return ctx.answerCallbackQuery('Admins only');
    if (activation.running) return ctx.answerCallbackQuery('A wave is already running');
    const wave = WAVES.find((w) => w.id === ctx.match[1])!;
    await ctx.answerCallbackQuery('Sending…');
    await ctx.editMessageText(`⏳ Sending the ${wave.label.toLowerCase()} wave… You get a report when it ends.`).catch(() => undefined);
    repo.logEvent(null, 'admin.activation', { by: ctx.from.id, wave: wave.id });
    // In the background: a wave takes minutes and the bot must keep answering everybody meanwhile.
    void activation
      .run(me(), wave.days)
      .then((r) => notifyOwners(bot, reportText(wave.label, r)))
      .catch((e) => notifyOwners(bot, `⚠️ The activation wave failed: ${e instanceof Error ? e.message : String(e)}`));
  });
}

function reportText(label: string, r: ActivationReport): string {
  return [
    `🚀 <b>Activation done</b> · ${label.toLowerCase()}`,
    '',
    `✅ Activated: <b>${fmt(r.sent)}</b> of ${fmt(r.planned)} (${fmt(r.picks)} picks sent)`,
    `🚫 Had blocked the bot: <b>${fmt(r.blocked)}</b>`,
    ...(r.failed ? [`⚠️ Not reached, still pending: ${fmt(r.failed)}`] : []),
    ...(r.stopped ? ['', `⏸ Stopped: ${r.stopped}.`] : []),
    '',
    'Send /activate for the next wave.',
  ].join('\n');
}

async function notifyOwners(bot: Bot, text: string): Promise<void> {
  for (const id of config.adminIds) await bot.api.sendMessage(id, text, { parse_mode: 'HTML' }).catch(() => undefined);
}
