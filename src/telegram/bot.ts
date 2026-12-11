import { Bot, GrammyError, InlineKeyboard, InputFile } from 'grammy';
import { autoRetry } from '@grammyjs/auto-retry';
import { apiThrottler } from '@grammyjs/transformer-throttler';
import { sequentialize } from '@grammyjs/runner';
import { existsSync, readFileSync } from 'node:fs';
import { stake10CardPng } from '../images/stake10Card.js';
import { winStampPng } from '../images/winStamp.js';
import { fileURLToPath } from 'node:url';
import { MediaCache } from './media.js';

const SAMPLE_CARD = fileURLToPath(new URL('../../assets/sample-card.png', import.meta.url));
// Intro video of the welcome: drop assets/intro-es.mp4 and assets/intro-en.mp4 (or one assets/intro.mp4 for both).
// No file, no video. Telegram's id of the upload is kept so the file is sent only once per restart.
const introFileIds = new Map<string, string>();
// The intro clip, in English and Spanish: on a member's first /start (BotFather does not accept it as the
// description picture) and with the activation promo. MP4 without sound, sent as an animation (muted, loops).
const INTRO_CLIPS: Record<'en' | 'es', string> = {
  en: fileURLToPath(new URL('../../media/bot-intro.mp4', import.meta.url)),
  es: fileURLToPath(new URL('../../media/bot-intro-es.mp4', import.meta.url)),
};
// The clip that presents Metrika's AI (scripts/ai-video.ts): sent when a member writes to the bot.
const AI_CLIPS: Record<'en' | 'es', string> = {
  en: fileURLToPath(new URL('../../media/metrika-ai.mp4', import.meta.url)),
  es: fileURLToPath(new URL('../../media/metrika-ai-es.mp4', import.meta.url)),
};
const introVideoPath = (l: string): string | null => {
  for (const name of [`intro-${l}.mp4`, 'intro.mp4']) {
    const p = fileURLToPath(new URL(`../../assets/${name}`, import.meta.url));
    if (existsSync(p)) return p;
  }
  return null;
};
import type { Publication, Repo } from '../db/repo.js';
import type { ChannelSender, Publisher, Sender } from '../core/publisher.js';
import type { Pick, PredictionEngine, Resolution } from '../engine/types.js';
import { MockEngine } from '../engine/mockEngine.js';
import { config, isAdmin } from '../config.js';
import { Activation } from '../core/activation.js';
import { trackKeyboard } from '../links.js';
import { registerActivation } from './activation.js';
import type { Sales } from '../core/sales.js';
import type { AdminStats } from '../core/adminStats.js';
import { registerAdminPanel, type AdminDeps } from './admin.js';
import { registerSupport } from './support.js';
import type { SupportDrafter } from '../core/supportAgent.js';
import type { SubscriptionManager } from '../core/subscriptions.js';
import type { Retention } from '../core/retention.js';
import { SUPPORTED, fmtShort, langOf, tx, type Lang } from '../core/i18n.js';
import { buildProfile } from '../core/profile.js';
import { LEVEL_ICON, engagementOf } from '../core/engagement.js';
import { fmtUnits } from '../core/units.js';
import { premiumCardPng, productCardPng } from '../images/productCard.js';
import { superoddsCardPng } from '../images/superoddsCard.js';
import { PREMIUM } from '../core/plans.js';
import { inviteCardPng } from '../images/inviteCard.js';
import { PRODUCTS, formatPrice } from '../core/products.js';
import {
  LANGUAGES,
  activationButtons,
  metrikaReply,
  metrikaReplyButtons,
  commandMenu,
  utm,
  planLabel,
  welcomeMessage,
  plansPost,
  esc,
  metrikaButton,
  offerPost,
  pickKeyboard,
  profileMessage,
  pickPost,
  resultReply,
  statsMessage,
  summaryPost,
  pickGone,
} from './templates.js';

interface Deps {
  token: string;
  stats: AdminStats;
  runtime: AdminDeps['runtime'];
  simulation: boolean;
  repo: Repo;
  publisher: Publisher;
  engine: PredictionEngine;
  metrikaUrl: string;
  /** Support agent that drafts answers to tickets; null = tickets without drafts. */
  supportDrafter?: SupportDrafter | null;
}

/** A tap not answered within this time shows "Loading…" to the member. */
const LOADING_AFTER_MS = 500;

/** Telegram module: transport (Sender) + user commands + admin test commands. */
export function createTelegramBot({ token, stats, runtime, simulation, repo, publisher, engine, metrikaUrl, supportDrafter = null }: Deps) {
  const bot = new Bot(token);

  // One tap at a time per member (owner): while a tap is being worked on, any other tap by the same
  // member is refused with a short notice, so nobody starts the same thing twice by tapping again.
  // And a tap that takes long says so: after half a second without an answer the member sees
  // "Loading…" on screen. (Updates of different members run side by side, see `run` in index.ts.)
  const busy = new Map<number, number>();
  const BUSY_MAX_MS = 60_000; // a tap stuck for longer no longer blocks its member
  bot.use(async (ctx, next) => {
    const q = ctx.callbackQuery;
    if (!q) return next();
    const who = q.from.id;
    const l = langOf(repo.getSubscriber(String(who))?.language ?? q.from.language_code);
    const since = busy.get(who);
    if (since !== undefined && Date.now() - since < BUSY_MAX_MS) {
      await ctx.api.answerCallbackQuery(q.id, { text: tx(l, '⏳ One moment, still working on your last tap…', '⏳ Un momento, sigo con tu toque anterior…') }).catch(() => undefined);
      return;
    }
    const mark = Date.now();
    busy.set(who, mark);
    let answered = false;
    const answer = ctx.answerCallbackQuery.bind(ctx);
    const loading = setTimeout(() => {
      if (answered) return;
      answered = true;
      answer({ text: tx(l, '⏳ Loading…', '⏳ Cargando…') }).catch(() => undefined);
    }, LOADING_AFTER_MS);
    // A tap can be answered once. A handler's notice goes out at once; its empty acknowledgement
    // waits (it is sent when the handler ends), so a handler that acknowledges first and then
    // works for long still shows "Loading…". If "Loading…" already went out, the handler's notice
    // is sent as a message instead, so it is never lost.
    ctx.answerCallbackQuery = (async (other?: string | { text?: string }, signal?: AbortSignal) => {
      const text = typeof other === 'string' ? other : other?.text;
      if (!text) return true as const;
      if (!answered) {
        answered = true;
        clearTimeout(loading);
        return answer(other as never, signal as never);
      }
      await ctx.reply(text).catch(() => undefined);
      return true as const;
    }) as typeof ctx.answerCallbackQuery;
    try {
      await next();
    } finally {
      clearTimeout(loading);
      if (busy.get(who) === mark) busy.delete(who);
      if (!answered) {
        answered = true;
        await answer().catch(() => undefined);
      }
    }
  });
  // Updates of one chat are still handled in the order they came, one after another.
  bot.use(sequentialize((ctx) => (ctx.chat ? String(ctx.chat.id) : ctx.from ? String(ctx.from.id) : undefined)));

  // Every user action is logged (commands, button taps, messages) and the profile kept fresh.
  bot.use(async (ctx, next) => {
    const from = ctx.from;
    if (from && ctx.chat?.type === 'private') {
      const sub = repo.getSubscriber(String(ctx.chat.id));
      if (sub) {
        repo.touchSubscriber(sub.id, {
          firstName: from.first_name,
          lastName: from.last_name,
          username: from.username,
          tgLanguage: from.language_code,
          isPremium: from.is_premium,
        });
        const text = ctx.message?.text;
        if (ctx.callbackQuery?.data) repo.logEvent(sub.id, 'user.tap', { data: ctx.callbackQuery.data });
        else if (text?.startsWith('/')) {
          const [command, ...args] = text.slice(1).split(/\s+/);
          repo.logEvent(sub.id, 'user.command', { command: command!.split('@')[0]!.toLowerCase(), args: args.join(' ').slice(0, 100) });
        } else if (text) repo.logEvent(sub.id, 'user.message', { text: text.slice(0, 500) });
      }
    }
    await next();
  });

  // The user blocked or unblocked the bot in Telegram.
  bot.on('my_chat_member', async (ctx) => {
    const sub = repo.getSubscriber(String(ctx.chat.id));
    if (!sub) return;
    const status = ctx.myChatMember.new_chat_member.status;
    if (status === 'kicked') {
      repo.setBlocked(sub.id);
      repo.logEvent(sub.id, 'user.blocked', {});
    } else if (status === 'member' && sub.status === 'blocked') {
      repo.setUnblocked(sub.id);
      repo.logEvent(sub.id, 'user.unblocked', {});
    }
  });

  /** The language buttons of /start. */
  const languageKeyboard = () => {
    const kb = new InlineKeyboard();
    LANGUAGES.forEach((l, i) => {
      kb.text(l.label, `lang:${l.code}`);
      if (i % 2 === 1) kb.row();
    });
    return kb;
  };

  /**
   * Sends a clip (the intro, or the one about Metrika's AI) with a caption and buttons. Uploaded once,
   * then reused by file id; a file id belongs to one bot, so it is cached per bot and language, and
   * uploaded again if refused.
   */
  const sendClip = async (
    chatId: number | string,
    l: 'en' | 'es',
    other: { caption: string; parse_mode?: 'HTML'; reply_markup?: InlineKeyboard | { inline_keyboard: { text: string; url?: string; callback_data?: string }[][] } },
    clip: 'intro' | 'ai' = 'intro',
  ) => {
    const file = (clip === 'ai' ? AI_CLIPS : INTRO_CLIPS)[l];
    if (!existsSync(file)) throw new Error(`${clip} clip missing: ${file}`);
    const key = `${clip}-clip:${l}:${bot.botInfo.username}`;
    const send = (clip: string | InputFile) => bot.api.sendAnimation(chatId, clip, other as never);
    const cached = repo.getMedia(key);
    const sent = cached
      ? await send(cached).catch((e) => {
          if (!/wrong file identifier|file reference|invalid file|wrong remote file/i.test(e instanceof Error ? e.message : String(e))) throw e;
          repo.deleteMedia(key);
          return send(new InputFile(file));
        })
      : await send(new InputFile(file));
    if (sent.animation && sent.animation.file_id !== cached) repo.setMedia(key, sent.animation.file_id);
    return sent;
  };

  // Imported members (ManyChat): the promo with the Spanish clip and 2 picks, wave by wave (/activate).
  const activation = new Activation(repo, publisher, engine, async (sub, caption) =>
    (await sendClip(sub.external_id, 'es', { caption, parse_mode: 'HTML', reply_markup: track(sub, { inline_keyboard: activationButtons('es') }) })).message_id,
  );
  registerActivation(bot, repo, activation, (chatId, caption) =>
    sendClip(chatId, 'es', { caption, parse_mode: 'HTML', reply_markup: { inline_keyboard: activationButtons('es') } }),
  );

  /** The user's invite link: t.me/<bot>?start=r<code>. */
  const inviteLink = (sub: { ref_code: string | null }) => `https://t.me/${bot.botInfo.username}?start=r${sub.ref_code ?? ''}`;
  // Pacing: stay inside Telegram's limits (about 30 messages/s overall, 1/s per chat) and
  // wait-and-retry when Telegram answers "too many requests" or the network hiccups.
  // 25 a second overall, not 30: a broadcast to tens of thousands runs at the limit for hours,
  // and the margin keeps it clear of Telegram's "too many requests".
  // The answer to a tap skips the queue: Telegram does not count it as a message, and behind a
  // broadcast it would reach the member seconds late.
  const throttle = apiThrottler({ global: { reservoir: 25, reservoirRefreshAmount: 25, reservoirRefreshInterval: 1000 } });
  bot.api.config.use((prev, method, payload, signal) => (method === 'answerCallbackQuery' ? prev(method, payload, signal) : throttle(prev, method, payload, signal)));
  bot.api.config.use(autoRetry({ maxRetryAttempts: 3, maxDelaySeconds: 60 }));
  // A tap made while the bot was restarting (or busy) reaches us after Telegram's deadline to
  // acknowledge it. The acknowledgement then fails, but the tap itself is still good: without this
  // the error stopped the handler half-way (a language chosen, and no welcome after it).
  bot.api.config.use(async (prev, method, payload, signal) => {
    try {
      return await prev(method, payload, signal);
    } catch (e) {
      if (method === 'answerCallbackQuery' && /query is too old|query id is invalid/i.test(e instanceof Error ? e.message : String(e))) return { ok: true, result: true } as never;
      throw e;
    }
  });

  const media = new MediaCache(repo);
  /** sendPhoto bound to a chat, in the shape MediaCache expects. */
  const photoTo =
    (chatId: string | number, extra: Parameters<typeof bot.api.sendPhoto>[2]) =>
    async (photo: string | Buffer) => {
      const msg = await bot.api.sendPhoto(chatId, typeof photo === 'string' ? photo : new InputFile(photo, 'image.png'), extra);
      return { messageId: msg.message_id, fileId: msg.photo.at(-1)?.file_id };
    };

  /** Share options for the user's invite link: copy, WhatsApp, Telegram, X. */
  const shareKeyboard = (sub: { ref_code: string | null; language?: string | null }, text: string) => {
    const link = inviteLink(sub);
    const enc = encodeURIComponent;
    return new InlineKeyboard()
      .copyText(tx(langOf(sub.language), '📋 Copy my link', '📋 Copiar mi enlace'), link)
      .row()
      .url('🟢 WhatsApp', `https://wa.me/?text=${enc(`${text} ${link}`)}`)
      .url('✈️ Telegram', `https://t.me/share/url?url=${enc(link)}&text=${enc(text)}`)
      .url('✖️ X', `https://twitter.com/intent/tweet?text=${enc(text)}&url=${enc(link)}`);
  };

  /** The language of the member in this chat (English until they choose). */
  const L = (ctx: { chat?: { id: number } }): Lang => langOf(ctx.chat ? repo.getSubscriber(String(ctx.chat.id))?.language : null);
  const NOT_RENEWING = (l: Lang) => tx(l, 'Your Premium does not renew automatically.', 'Tu Premium no se renueva automáticamente.');
  const START_FIRST = (l: Lang) => tx(l, 'Send /start first.', 'Envía /start primero.');

  // Set after creation (Sales needs the sender, the bot needs Sales).
  let sales!: Sales;
  let subscriptions!: SubscriptionManager;
  let retention!: Retention;

  /**
   * The pick's texts (market, selection, analysis) in the member's language. The stored pick is
   * in the bot's default language; other languages are fetched from the engine once and cached.
   */
  const localized = new Map<string, Promise<Pick | null>>();
  async function inLang(pick: Pick, l: Lang): Promise<Pick> {
    if (l === config.metrikaLang || engine.name === 'mock' || pick.legs?.length) return pick;
    const key = `${l}:${pick.id}`;
    if (!localized.has(key)) localized.set(key, engine.getPick(pick.id, l).catch(() => null));
    const t = await localized.get(key)!;
    if (!t) localized.delete(key);
    return t ? { ...pick, market: t.market, selection: t.selection, analysis: t.analysis, league: t.league } : pick;
  }
  /** Cache key and language for Metrika's images: one upload per pick and language. */
  const imgKey = (kind: string, pickId: string, l: Lang) => (l === config.metrikaLang ? `${kind}:${pickId}` : `${kind}:${l}:${pickId}`);

  /** Link buttons counted per member (see links.ts); without LINK_BASE_URL the keyboard is left as it is. */
  const track = <K extends { inline_keyboard: any[][] } | undefined>(sub: { id: number }, keyboard: K, pickId?: string): K =>
    keyboard && config.linkBaseUrl && config.exportToken ? (trackKeyboard(config.linkBaseUrl, config.exportToken, sub.id, keyboard, pickId) as unknown as K) : keyboard;

  // Sender: the only place that talks to the Telegram API on behalf of the core.
  const sender: Sender = {
    async sendPick(sub, stored, product) {
      const l = langOf(sub.language);
      const pick = await inLang(stored, l);
      const { text, keyboard } = pickPost(pick, metrikaUrl, simulation, product, l);
      const extra = { caption: text, parse_mode: 'HTML' as const, reply_markup: track(sub, keyboard, pick.id) };
      // Combos get our own combo card; single picks the official Metrika card.png. Each image
      // is fetched and uploaded once per pick, however many subscribers receive it.
      const id = pick.legs?.length
        ? await media.send(`combo:${l}:${product?.id ?? 'combo'}:${pick.id}`, () => superoddsCardPng(product ?? PRODUCTS.superodds, { odds: pick.odds, legs: pick.legs?.length, lang: l }, tx(l, 'Premium combo', 'Combinada premium')), photoTo(sub.external_id, extra))
        : product?.kind === 'single'
          ? // Sent as STAKE 10: Metrika's card with its stake chip replaced by "STAKE 10" (own cache key).
            await media.send(imgKey('card10', pick.id, l), async () => { const c = await engine.getCardImage?.(pick.id, l); return c ? stake10CardPng(c) : null; }, photoTo(sub.external_id, extra))
          : await media.send(imgKey('card', pick.id, l), async () => (await engine.getCardImage?.(pick.id, l)) ?? null, photoTo(sub.external_id, extra));
      if (id) return id;
      // Every pick goes out with Metrika's own card. If it can't be fetched right now, the send
      // fails and is retried (reconcile), never replaced by another image. The mock engine has
      // no cards, so it uses the sample card.
      if (engine.name !== 'mock') throw new Error(`Metrika card.png not available for pick ${pick.id}; will retry`);
      return (await media.send('sample-card', () => readFileSync(SAMPLE_CARD), photoTo(sub.external_id, extra)))!;
    },
    async sendResult(sub, replyTo, pick, status, stats, product) {
      const l = langOf(sub.language);
      const { lead, text, keyboard } = resultReply(pick, status, stats, metrikaUrl, product, l);
      // Every win can bring new users: "Share your win" opens the share options with the user's invite link.
      // "I won too!" tells us who really plays the picks (the strongest engagement signal).
      if (status === 'won' && keyboard) {
        keyboard
          .row()
          .text(tx(l, '🙌 I won too!', '🙌 ¡Yo también gané!'), `won:${pick.id}`)
          .text(tx(l, '📣 Share your win', '📣 Comparte tu victoria'), `share:win:${pick.odds.toFixed(2)}`);
      }
      const reply = { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } };
      if (lead) {
        // Big emoji, then the result (on the verified ticket.png when Metrika has it). Both reply
        // to the pick post, so the user can tap back to the pick from either.
        const first = await bot.api.sendMessage(sub.external_id, lead, reply);
        const extra = { caption: text, parse_mode: 'HTML' as const, reply_markup: track(sub, keyboard, pick.id), ...reply };
        const ticket =
          status === 'won' && !pick.legs?.length
            ? // Metrika's verified ticket with the WIN stamp; a STAKE 10 also gets its gold chip and border.
              await media.send(
                imgKey(product?.kind === 'single' ? 'ticketwin10' : 'ticketwin', pick.id, l),
                async () => {
                  const t = await engine.getTicketImage?.(pick.id, l);
                  return t ? winStampPng(product?.kind === 'single' ? stake10CardPng(t) : t, l) : null;
                },
                photoTo(sub.external_id, extra),
              )
            : null;
        if (!ticket) await bot.api.sendMessage(sub.external_id, text, { parse_mode: 'HTML', reply_markup: track(sub, keyboard, pick.id), ...reply });
        return first.message_id;
      }
      const msg = await bot.api.sendMessage(sub.external_id, text, { parse_mode: 'HTML', reply_markup: track(sub, keyboard, pick.id), ...reply });
      return msg.message_id;
    },
    async sendOffer(sub, offer, product, offerCtx) {
      const l = langOf(sub.language);
      const { text, keyboard } = offerPost(offer, product, offerCtx, l);
      // Product image (template with real catalog data), uploaded once per product and price.
      const extra = { caption: text, parse_mode: 'HTML' as const, reply_markup: track(sub, keyboard) };
      if (product.kind === 'combo') {
        // SUPERODDS: the odds are the hero, plus the user's streak when it is 3+ (per user image).
        const r = offerCtx.record;
        const streak = r && r.run >= 3 ? `${r.wins}/${r.total}/${r.run}` : '';
        const key = `offer:${l}:${product.id}:${offerCtx.price}:${offerCtx.referencePrice ?? ''}:${offerCtx.odds ?? ''}:${offerCtx.legs ?? ''}:${streak}`;
        return (await media.send(
          key,
          () => superoddsCardPng(product, { odds: offerCtx.odds, legs: offerCtx.legs, price: offerCtx.price, reference: offerCtx.referencePrice, record: r, lang: l }, tx(l, 'Premium pick', 'Pick premium')),
          photoTo(sub.external_id, extra),
        ))!;
      }
      const key = `offer:${l}:${product.id}:${offerCtx.price}:${offerCtx.referencePrice ?? ''}`;
      return (await media.send(key, () => productCardPng(product, offerCtx.price, offerCtx.referencePrice, l), photoTo(sub.external_id, extra)))!;
    },
    async sendPlans(sub, view) {
      const l = langOf(sub.language);
      const { text, keyboard } = plansPost(view, l);
      const prices = view.plans.map(({ plan }) => ({ label: planLabel(plan, l), price: formatPrice(plan.price, plan.currency), best: plan.days === 30 }));
      const key = `premium:${l}:${prices.map((p) => p.label + p.price).join('|')}`;
      const extra = { caption: text, parse_mode: 'HTML' as const, reply_markup: keyboard };
      return (await media.send(key, () => premiumCardPng(PREMIUM.name, tx(l, PREMIUM.tagline, '5–10 picks al día + 1 STAKE 10 al día'), prices, l), photoTo(sub.external_id, extra)))!;
    },
    async sendImage(sub, png, caption, cacheKey) {
      const extra = { caption, parse_mode: 'HTML' as const };
      if (cacheKey) return (await media.send(cacheKey, () => png, photoTo(sub.external_id, extra)))!;
      const msg = await bot.api.sendPhoto(sub.external_id, new InputFile(png, 'image.png'), extra);
      return msg.message_id;
    },
    async sendShareable(sub, png, caption, shareText, cacheKey) {
      // upsert gives older accounts their invite code.
      const withCode = repo.upsertSubscriber(sub.external_id, sub.username);
      const reply_markup = shareKeyboard({ ...withCode, language: sub.language }, shareText);
      if (!png) return (await bot.api.sendMessage(sub.external_id, caption, { parse_mode: 'HTML', reply_markup })).message_id;
      const extra = { caption, parse_mode: 'HTML' as const, reply_markup };
      if (cacheKey) return (await media.send(cacheKey, () => png, photoTo(sub.external_id, extra)))!;
      return (await bot.api.sendPhoto(sub.external_id, new InputFile(png, 'image.png'), extra)).message_id;
    },
    async sendText(sub, html, buttons) {
      let reply_markup: InlineKeyboard | undefined;
      if (buttons?.length) {
        reply_markup = new InlineKeyboard();
        // Buttons with `data` on the same row (e.g. Yes | No); link buttons each on their own row.
        for (const b of buttons) b.url ? reply_markup.url(b.text, b.url).row() : reply_markup.text(b.text, b.data!);
      }
      const msg = await bot.api.sendMessage(sub.external_id, html, { parse_mode: 'HTML', reply_markup });
      return msg.message_id;
    },
    async sendSummary(sub, window, stats) {
      const msg = await bot.api.sendMessage(sub.external_id, summaryPost(window, stats, bot.botInfo.username ?? "", langOf(sub.language)), {
        link_preview_options: { is_disabled: true },
        parse_mode: 'HTML',
        reply_markup: track(sub, metrikaButton(metrikaUrl, langOf(sub.language), 'summary')),
      });
      return msg.message_id;
    },
  };

  /**
   * Public results channel (CHANNEL_ID): each free pick with Metrika's card and a button to the
   * bot, then its result as a reply (the verified ticket for wins). No vote or test buttons there.
   */
  const channelSender: ChannelSender = {
    async postPick(stored) {
      const l = langOf(config.channelLang);
      const pick = await inLang(stored, l);
      const { text } = pickPost(pick, metrikaUrl, false, undefined, l);
      const extra = { caption: text, parse_mode: 'HTML' as const, reply_markup: channelKeyboard(pick, l) };
      const id = await media.send(imgKey('card', pick.id, l), async () => (await engine.getCardImage?.(pick.id, l)) ?? null, photoTo(config.channelId, extra));
      if (id) return id;
      if (engine.name !== 'mock') throw new Error(`Metrika card.png not available for pick ${pick.id}; will retry`);
      return (await media.send('sample-card', () => readFileSync(SAMPLE_CARD), photoTo(config.channelId, extra)))!;
    },
    async postResult(replyTo, pick, status, stats) {
      const l = langOf(config.channelLang);
      const { text } = resultReply(pick, status, stats, metrikaUrl, undefined, l);
      const reply = { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } };
      const extra = { caption: text, parse_mode: 'HTML' as const, reply_markup: channelKeyboard(null, l), ...reply };
      if (status === 'won') {
        const ticket = await media.send(imgKey('ticketwin', pick.id, l), async () => { const t = await engine.getTicketImage?.(pick.id, l); return t ? winStampPng(t, l) : null; }, photoTo(config.channelId, extra));
        if (ticket) return ticket;
      }
      const msg = await bot.api.sendMessage(config.channelId, text, { parse_mode: 'HTML', reply_markup: channelKeyboard(null, l), ...reply });
      return msg.message_id;
    },
  };
  /** Channel buttons: the bookmaker (when it has a real link) and the way into the bot. */
  const channelKeyboard = (pick: Pick | null, l: Lang) => {
    const kb = new InlineKeyboard();
    if (pick && /^https?:\/\//.test(pick.operator.affiliateUrl)) kb.url(tx(l, `🎯 Place your bet at ${pick.operator.name}`, `🎯 Apuesta en ${pick.operator.name}`), utm(pick.operator.affiliateUrl, 'channel_operator')).row();
    return kb.url(tx(l, '🚀 Get the picks free', '🚀 Recibe los picks gratis'), `https://t.me/${bot.botInfo.username}?start=channel`);
  };

  // Admin panel (/admin). Registered before the catch-all text handler.
  registerAdminPanel(bot, { repo, stats, publisher, sender, sales: () => sales, subscriptions: () => subscriptions, runtime });

  // --- Sales: offer buttons ----------------------------------------------------

  bot.callbackQuery(/^buy:(\d+)$/, async (ctx) => {
    if (!sales.payments.simulated) return ctx.answerCallbackQuery(tx(L(ctx), 'Use the payment link', 'Usa el enlace de pago'));
    const sub = repo.getSubscriber(String(ctx.chat!.id));
    if (!sub) return ctx.answerCallbackQuery(START_FIRST(L(ctx)));
    const result = await sales.confirmPurchase(sub, Number(ctx.match[1]), `sim-${Date.now()}`);
    await ctx.answerCallbackQuery(result);
    if (result.includes('✅')) {
      await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
    } else {
      await ctx.reply(result);
    }
  });

  // Real payments: the buyer pays on Kunfupay, then taps "I've paid" (webhook/polling also confirm it).
  bot.callbackQuery(/^paid:(\d+)$/, async (ctx) => {
    const sub = repo.getSubscriber(String(ctx.chat!.id));
    if (!sub || !sales.payments.checkNow) return ctx.answerCallbackQuery();
    try {
      const state = await sales.payments.checkNow(Number(ctx.match[1]), sub.id);
      if (state === 'paid') {
        await ctx.answerCallbackQuery(tx(L(ctx), 'Payment confirmed ✅', 'Pago confirmado ✅'));
        await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
      } else {
        await ctx.answerCallbackQuery({ text: tx(L(ctx), 'We haven’t received the payment yet. It can take a minute.', 'Aún no hemos recibido el pago. Puede tardar un minuto.'), show_alert: true });
      }
    } catch (e) {
      console.error('checkNow failed', e);
      await ctx.answerCallbackQuery(tx(L(ctx), 'Could not check the payment. Try again in a minute.', 'No hemos podido comprobar el pago. Inténtalo en un minuto.'));
    }
  });

  // "Did you play them?" (the push to bet): the answer replaces the buttons.
  bot.callbackQuery(/^bet:(yes|no)$/, async (ctx) => {
    const sub = repo.getSubscriber(String(ctx.chat!.id));
    await ctx.answerCallbackQuery();
    await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
    if (sub) await sales.answerBet(sub, ctx.match[1] === 'yes');
  });

  bot.callbackQuery(/^interest:(\d+):(yes|no)$/, async (ctx) => {
    const sub = repo.getSubscriber(String(ctx.chat!.id));
    await ctx.answerCallbackQuery();
    await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
    if (sub) await sales.answerInterest(sub, Number(ctx.match[1]), ctx.match[2] === 'yes');
  });

  bot.callbackQuery(/^decline:(\d+)$/, async (ctx) => {
    const sub = repo.getSubscriber(String(ctx.chat!.id));
    await ctx.answerCallbackQuery();
    await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
    if (sub) await sales.decline(sub, Number(ctx.match[1]));
  });

  // --- User commands ---------------------------------------------------------

  bot.command('start', async (ctx) => {
    if (!ctx.from) return;
    const known = repo.getSubscriber(String(ctx.chat.id));
    const sub = repo.upsertSubscriber(String(ctx.chat.id), ctx.from.username ?? null);
    if (sub.banned) return; // blocked by an owner: no way back in
    const payload = ctx.match.trim();
    if (ctx.me.username) repo.setBot(sub.id, ctx.me.username); // the bot they started, set once (imported members keep theirs)
    // First /start here: a brand-new member, or one imported from ManyChat who has not been here yet.
    const firstStart = !known || !repo.hasEventType(sub.id, 'user.joined');
    if (firstStart) {
      repo.touchSubscriber(sub.id, {
        firstName: ctx.from.first_name,
        lastName: ctx.from.last_name,
        username: ctx.from.username,
        tgLanguage: ctx.from.language_code,
        isPremium: ctx.from.is_premium,
      });
      // Where they came from: an invite link, a campaign tag (t.me/<bot>?start=<tag>), or directly.
      repo.setSource(sub.id, /^r[0-9a-f]+$/.test(payload) ? 'referral' : payload && !/^p\d+$/.test(payload) ? payload : 'direct');
      repo.logEvent(sub.id, 'user.joined', { payload, tgLanguage: ctx.from.language_code, ...(known ? { source: sub.source } : {}) });
    }
    // Deep link from a summary line: /start p<publicationId> → point at the original pick.
    // Invite link: /start r<code> → remember who invited this user (counted once they choose a language).
    const ref = /^r([0-9a-f]+)$/.exec(ctx.match.trim());
    if (ref && !sub.language) {
      const referrer = repo.getSubscriberByRefCode(ref[1]!);
      if (referrer) repo.setReferredBy(sub.id, referrer.id);
    }
    const deep = /^p(\d+)$/.exec(ctx.match.trim());
    if (deep) {
      await ctx.deleteMessage().catch(() => {});
      const messageId = repo.pickMessageId(Number(deep[1]), sub.id);
      if (!messageId) return ctx.reply(tx(L(ctx), 'This pick was sent before you joined.', 'Este pick se envió antes de que te unieras.'));
      try {
        return await ctx.reply(tx(L(ctx), '👆 This is the pick', '👆 Este es el pick'), { reply_parameters: { message_id: messageId } });
      } catch (e) {
        // The member deleted that post or emptied the chat: nothing to point at, so the pick is told in a few lines.
        const pub = repo.getPublication(Number(deep[1]));
        if (!pub || !(e instanceof GrammyError) || !/repl(y|ied)/i.test(e.description)) throw e;
        const l = L(ctx);
        return ctx.reply(pickGone(await inLang(JSON.parse(pub.snapshot) as Pick, l), pub.status, l), { parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
      }
    }
    const greeting = '👋 Welcome to Metrika Picks!\n\nChoose your language · Elige tu idioma:';
    // First /start: the intro clip (Spanish for Telegram apps in Spanish) with the language buttons
    // under it. Later ones: the text only, so the clip is never shown twice.
    if (firstStart) {
      try {
        await sendClip(ctx.chat.id, ctx.from.language_code?.startsWith('es') ? 'es' : 'en', { caption: greeting, reply_markup: languageKeyboard() });
        return;
      } catch (e) {
        console.error('start clip failed', e instanceof Error ? e.message : e);
      }
    }
    await ctx.reply(greeting, { reply_markup: languageKeyboard() });
  });

  // "Cambia tu idioma" under the activation promo: the same language choice as /start.
  bot.callbackQuery('act:lang', async (ctx) => {
    await ctx.answerCallbackQuery();
    await ctx.reply('🌍 Choose your language · Elige tu idioma:', { reply_markup: languageKeyboard() });
  });

  // Welcome: the real record, what they get, and a first pick right now. Sent once.
  const sendWelcome = async (chatId: number, subId: number, l: Lang) => {
    if (repo.hasEventType(subId, 'user.welcomed')) return;
    const fresh = repo.getSubscriberById(subId)!;
    const record = await engine.getRecord?.().catch(() => null) ?? null;
    const intro = introVideoPath(l);
    if (intro) {
      await bot.api
        .sendVideo(chatId, introFileIds.get(intro) ?? new InputFile(intro), { supports_streaming: true })
        .then((m) => introFileIds.set(intro, m.video.file_id))
        .catch((e) => console.error('intro video failed', e instanceof Error ? e.message : e));
    }
    // "Your first pick" is only promised when one can really be sent now.
    await bot.api.sendMessage(chatId, welcomeMessage(record, config.picksPerBatch, l, await publisher.hasOpenPick()), { parse_mode: 'HTML' });
    const first = await publisher.sendFirstPick(fresh).catch((e) => (console.error('first pick failed', e instanceof Error ? e.message : e), null));
    repo.logEvent(subId, 'user.welcomed', { firstPick: first?.id ?? null });
    if (!first) {
      const next = await publisher.nextBatchAt();
      const at = next && Date.parse(next) > Date.now() ? `<b>${new Date(next).toISOString().slice(11, 16)} UTC</b>` : '';
      await bot.api.sendMessage(
        chatId,
        tx(
          l,
          `⏳ No open pick right now. Your first picks arrive with the next batch${at ? ` at ${at}` : ' soon'}.`,
          `⏳ Ahora no hay picks abiertos. Los primeros llegan con la próxima tanda${at ? ` a las ${at}` : ' muy pronto'}.`,
        ),
        { parse_mode: 'HTML' },
      );
    }
  };

  // Asked after the welcome and the first pick. There is no way to say "not now": four region
  // buttons for a one-tap answer, and the country itself as free text (the list is long; answers
  // are standardised later). ("country:welcome" is the older flow, where the welcome waited for
  // this answer: still honoured for members who were in the middle of it.)
  const REGIONS: { code: string; en: string; es: string }[] = [
    { code: 'eu', en: '🇪🇺 Europe', es: '🇪🇺 Europa' },
    { code: 'latam', en: '🌎 Latam', es: '🌎 Latam' },
    { code: 'usa', en: '🇺🇸 USA', es: '🇺🇸 USA' },
    { code: 'africa', en: '🌍 Africa', es: '🌍 África' },
  ];
  const POINT_DOWN = '👇'.repeat(13);
  const writeCountry = (l: Lang) => `${tx(l, '<b>Write the name of your country below</b>', '<b>Escribe el nombre de tu país aquí abajo</b>')}\n${POINT_DOWN}`;
  const askCountry = async (chatId: number, subId: number, l: Lang, thenWelcome = false) => {
    repo.setAwaiting(subId, thenWelcome ? 'country:welcome' : 'country');
    const kb = new InlineKeyboard();
    REGIONS.forEach((r, i) => {
      if (i === 2) kb.row();
      kb.text(tx(l, r.en, r.es), `country:r:${r.code}`);
    });
    await bot.api.sendMessage(
      chatId,
      [
        tx(
          l,
          '🌍 To give you the <b>best picks possible</b>, we need to know <b>where you are from</b>.',
          '🌍 Para darte los <b>mejores picks posibles</b>, necesitamos saber <b>de dónde eres</b>.',
        ),
        '',
        writeCountry(l),
      ].join('\n'),
      { parse_mode: 'HTML', reply_markup: kb },
    );
  };

  // A region button: saved at once, and the same message now asks only for the country (no new
  // message). The question stays open, so what they write next is their country.
  bot.callbackQuery(/^country:r:(\w+)$/, async (ctx) => {
    const region = REGIONS.find((r) => r.code === ctx.match[1]);
    const sub = repo.getSubscriber(String(ctx.chat!.id));
    await ctx.answerCallbackQuery();
    if (!sub || !region) return;
    const l = langOf(sub.language);
    repo.setRegion(sub.id, region.code);
    repo.logEvent(sub.id, 'user.country', { region: region.code });
    if (!sub.country && !sub.awaiting) repo.setAwaiting(sub.id, 'country');
    const text = sub.country ? `✅ <b>${tx(l, region.en, region.es)}</b>` : `✅ <b>${tx(l, region.en, region.es)}</b>\n\n${writeCountry(l)}`;
    await ctx.editMessageText(text, { parse_mode: 'HTML' }).catch(() => {});
  });

  // "Ahora no" is no longer offered; the handler stays for the questions already in members' chats.
  bot.callbackQuery('country:skip', async (ctx) => {
    const sub = repo.getSubscriber(String(ctx.chat!.id));
    const welcome = sub?.awaiting === 'country:welcome';
    if (sub?.awaiting?.startsWith('country')) repo.setAwaiting(sub.id, null);
    if (sub) repo.logEvent(sub.id, 'user.country', { skipped: true });
    await ctx.answerCallbackQuery();
    await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
    if (sub && welcome) await sendWelcome(ctx.chat!.id, sub.id, langOf(sub.language));
  });

  bot.callbackQuery(/^lang:(\w+)$/, async (ctx) => {
    const code = ctx.match[1]!;
    const sub = repo.upsertSubscriber(String(ctx.chat!.id), ctx.from.username ?? null);
    if (sub.banned) return ctx.answerCallbackQuery();
    const firstTime = !sub.language;
    const returning = !firstTime && sub.status !== 'active'; // had sent /stop and is back
    repo.setLanguage(sub.id, code);
    repo.logEvent(sub.id, 'user.language', { language: code, firstTime });
    // A friend who followed an invite link counts once they choose a language.
    if (firstTime && sub.referred_by) void sales.onReferralQualified(sub.referred_by).catch((e) => console.error('referral failed', e));
    const label = LANGUAGES.find((x) => x.code === code)?.label ?? code;
    const l = langOf(code);
    // Spoken today: English and Spanish. Other choices are served in English for now.
    const langSet = tx(l, `✅ Language set: ${label}`, `✅ Idioma: ${label}`) + (SUPPORTED.includes(code as Lang) ? '' : '\n\n(For now the bot speaks English.)');
    await ctx.answerCallbackQuery();
    // The choice replaces the buttons. Under the intro clip it is the clip's caption, not a text.
    const msg = ctx.callbackQuery.message;
    const settle = (text: string) =>
      (msg && 'caption' in msg && msg.caption !== undefined ? ctx.editMessageCaption({ caption: text }) : ctx.editMessageText(text)).catch((e) =>
        console.error('language message not updated', e instanceof Error ? e.message : e),
      );
    // The command menu in the language they chose (Telegram would otherwise use the app's language).
    await bot.api.setMyCommands(commandMenu(l, simulation), { scope: { type: 'chat', chat_id: ctx.chat!.id } }).catch(() => undefined);
    if (returning) {
      // Back after /stop: say so and send a pick right away, like a newcomer.
      await settle(langSet);
      repo.logEvent(sub.id, 'user.returned', {});
      await ctx.reply(tx(l, '👋 <b>Welcome back!</b> Your picks are on again.', '👋 <b>¡Bienvenido de nuevo!</b> Tus picks vuelven a estar activos.'), { parse_mode: 'HTML' });
      await publisher.sendFirstPick(repo.getSubscriberById(sub.id)!).catch(() => null);
      if (!sub.country && !sub.region) await askCountry(ctx.chat!.id, sub.id, l).catch(() => undefined);
      return;
    }
    if (!firstTime) {
      await settle(langSet);
      // Members from before the country question are asked the first time they pass through here.
      // Not again while the question is already waiting for them (a second tap on the language).
      if (!sub.country && !sub.region && !sub.awaiting?.startsWith('country')) await askCountry(ctx.chat!.id, sub.id, l).catch(() => undefined);
      return;
    }
    await settle(langSet);
    // A pick right away: the welcome and the first pick come first, whatever the member does next.
    // The country question follows; it never stands between a newcomer and a pick.
    await sendWelcome(ctx.chat!.id, sub.id, l).catch((e) => console.error('welcome failed', e instanceof Error ? e.message : e));
    await askCountry(ctx.chat!.id, sub.id, l).catch(() => undefined);
  });

  bot.command('invite', async (ctx) => {
    if (!repo.getSubscriber(String(ctx.chat.id))?.language) return ctx.reply(START_FIRST(L(ctx)));
    // upsert also gives older accounts their invite code.
    const sub = repo.upsertSubscriber(String(ctx.chat.id), ctx.from?.username ?? null);
    const per = config.referralsPerGift;
    const joined = repo.qualifiedReferrals(sub.id);
    const l = langOf(sub.language);
    const nextAt = (Math.floor(joined / per) + 1) * per;
    const caption = [
      tx(l, '🎁 <b>INVITE YOUR FRIENDS</b>', '🎁 <b>INVITA A TUS AMIGOS</b>'),
      '',
      tx(l, `Every <b>${per} friends</b> who join with your link = <b>1 free STAKE 10</b>.`, `Cada <b>${per} amigos</b> que entren con tu enlace = <b>1 STAKE 10 gratis</b>.`),
      tx(l, `👥 Joined: <b>${joined}</b> · next gift at <b>${nextAt}</b>`, `👥 Han entrado: <b>${joined}</b> · próximo regalo con <b>${nextAt}</b>`),
      '',
      `🔗 <code>${inviteLink(sub)}</code>  <i>(${tx(l, 'tap to copy', 'toca para copiar')})</i>`,
    ].join('\n');
    const gifts = repo.referralGifts(sub.id);
    repo.logEvent(sub.id, 'share.opened', { from: 'invite' });
    const extra = {
      caption,
      parse_mode: 'HTML' as const,
      reply_markup: shareKeyboard(sub, tx(l, '🔥 Free winning picks from METRIKA. Join here:', '🔥 Picks ganadores gratis de METRIKA. Entra aquí:')),
    };
    await media.send(`invite:${l}:${per}:${joined % per}:${gifts}`, () => inviteCardPng({ perGift: per, joined, gifts, lang: l }), photoTo(ctx.chat.id, extra));
  });

  // "Share your win": one short message with the share options (keeps the chat clean).
  bot.callbackQuery(/^share:win:([\d.]+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    if (!repo.getSubscriber(String(ctx.chat!.id))) return;
    const sub = repo.upsertSubscriber(String(ctx.chat!.id), ctx.from.username ?? null);
    repo.logEvent(sub.id, 'share.opened', { from: 'win', odds: ctx.match[1] });
    const l = langOf(sub.language);
    const n = config.referralsPerGift;
    await ctx.reply(tx(l, `📣 <b>Share your win</b>\nEvery ${n} friends who join = <b>1 free STAKE 10</b>`, `📣 <b>Comparte tu victoria</b>\nCada ${n} amigos que entren = <b>1 STAKE 10 gratis</b>`), {
      parse_mode: 'HTML',
      reply_markup: shareKeyboard(sub, tx(l, `✅ I just won @${ctx.match[1]} with METRIKA picks 🔥 Join free:`, `✅ Acabo de ganar @${ctx.match[1]} con los picks de METRIKA 🔥 Entra gratis:`)),
    });
  });

  // "I won too!" under a win: counted once per member and pick.
  bot.callbackQuery(/^won:(.+)$/, async (ctx) => {
    const sub = repo.getSubscriber(String(ctx.chat!.id));
    const pickId = ctx.match[1]!;
    const l = L(ctx);
    if (!sub) return ctx.answerCallbackQuery();
    if (repo.hasEvent(sub.id, 'pick.won_too', 'pickId', pickId)) return ctx.answerCallbackQuery(tx(l, '🙌 Already counted. Well played!', '🙌 Ya está contado. ¡Bien jugado!'));
    repo.logEvent(sub.id, 'pick.won_too', { pickId });
    // The tap stays on the result: the button gets a ✔️ at the end; the other buttons are kept.
    const rows = ctx.callbackQuery.message?.reply_markup?.inline_keyboard;
    if (rows) {
      const marked = rows.map((row) =>
        row.map((b) => ('callback_data' in b && b.callback_data?.startsWith('won:') ? { ...b, text: tx(l, '🙌 I won too!', '🙌 ¡Yo también gané!') + ' ✔️' } : b)),
      );
      await ctx.editMessageReplyMarkup({ reply_markup: { inline_keyboard: marked } }).catch(() => {});
    }
    await ctx.answerCallbackQuery(tx(l, '🙌 Congratulations! Keep it going.', '🙌 ¡Enhorabuena! A por la siguiente.'));
  });

  bot.callbackQuery(/^guar:(\d+):(yes|no)$/, async (ctx) => {
    const sub = repo.getSubscriber(String(ctx.chat!.id));
    await ctx.answerCallbackQuery();
    await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
    if (sub) await sales.answerGuarantee(sub, Number(ctx.match[1]), ctx.match[2] === 'yes');
  });

  bot.command('stats', async (ctx) => {
    const sub = repo.getSubscriber(String(ctx.chat.id));
    if (!sub) return ctx.reply(START_FIRST(L(ctx)));
    const l = langOf(sub.language);
    const stats = publisher.userStats(sub.id);
    const last = repo
      .userResolved(sub.id, 10)
      .map((p) => ({ pick: JSON.parse(p.snapshot) as Pick, status: p.status }));
    // Premium status in one line, so members always know where they stand.
    const access = repo.activeSubscription(sub.id);
    const renewing = repo.renewingRecurring(sub.id);
    const premium = access
      ? `\n\n💎 <b>Premium</b> ${renewing ? tx(l, 'renews', 'se renueva el') : tx(l, 'active until', 'activo hasta el')} <b>${fmtShort(access.ends_at).slice(0, 5)}</b> · /subscription`
      : '';
    await ctx.reply(statsMessage(stats, last, l, publisher.userRecord(sub.id)) + premium, { parse_mode: 'HTML', reply_markup: metrikaButton(metrikaUrl, l, 'stats') });
  });

  // The member's own week, as an image to share (also sent by itself on Mondays after a good week).
  bot.command('recap', async (ctx) => {
    const sub = repo.getSubscriber(String(ctx.chat.id));
    if (!sub?.language) return ctx.reply(START_FIRST(L(ctx)));
    await retention.sendRecap(sub, new Date(), true);
  });

  bot.command(['subscription', 'premium'], async (ctx) => {
    const sub = repo.getSubscriber(String(ctx.chat.id));
    if (!sub?.language) return ctx.reply(START_FIRST(L(ctx)));
    await sales.showPlans(sub);
  });

  // --- Premium subscription: buy, subscribe, cancel the renewal -----------------------

  // "Keep Premium" on the status view: show the plans (creates the checkouts only now).
  bot.callbackQuery('plans:buy', async (ctx) => {
    const sub = repo.getSubscriber(String(ctx.chat!.id));
    await ctx.answerCallbackQuery();
    if (sub) await sales.showPlans(sub, 'menu', new Date(), { buy: true });
  });

  // Simulated payments: tapping Weekly / Monthly subscribes at once.
  bot.callbackQuery(/^subpay:(\d+)$/, async (ctx) => {
    if (!sales.payments.simulated) return ctx.answerCallbackQuery(tx(L(ctx), 'Use the payment link', 'Usa el enlace de pago'));
    const result = await subscriptions.simulateSubscribe(Number(ctx.match[1]));
    await ctx.answerCallbackQuery(result);
    await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
  });

  bot.callbackQuery('subcancel:ask', async (ctx) => {
    const sub = repo.getSubscriber(String(ctx.chat!.id));
    const access = sub && repo.activeSubscription(sub.id);
    await ctx.answerCallbackQuery();
    const l = L(ctx);
    if (!sub || !access || !repo.renewingRecurring(sub.id)) return ctx.reply(NOT_RENEWING(l));
    await ctx.reply(
      [
        tx(l, '🔕 <b>Cancel the auto-renewal?</b>', '🔕 <b>¿Cancelar la renovación automática?</b>'),
        '',
        tx(l, 'You keep Premium until ', 'Mantienes Premium hasta el ') + `<b>${fmtShort(access.ends_at)}</b>.`,
        tx(l, 'After that you will not be charged again.', 'Después no se te volverá a cobrar.'),
      ].join('\n'),
      { parse_mode: 'HTML', reply_markup: new InlineKeyboard().text(tx(l, 'Yes, cancel it', 'Sí, cancelar'), 'subcancel:yes').text(tx(l, 'No, keep it', 'No, mantener'), 'subcancel:no') },
    );
  });

  bot.callbackQuery('subcancel:no', async (ctx) => {
    await ctx.answerCallbackQuery(tx(L(ctx), '👍 Premium keeps renewing', '👍 Premium se sigue renovando'));
    await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
  });

  bot.callbackQuery('subcancel:yes', async (ctx) => {
    const sub = repo.getSubscriber(String(ctx.chat!.id));
    if (!sub) return ctx.answerCallbackQuery();
    const result = await subscriptions.cancelRenewal(sub, 'user');
    await ctx.answerCallbackQuery();
    await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
    const access = repo.activeSubscription(sub.id);
    const l = langOf(sub.language);
    if (result === 'error') return ctx.reply(tx(l, '⚠️ We could not cancel it right now. Please try again in a minute, or write to /support.', '⚠️ No hemos podido cancelarla ahora. Inténtalo en un minuto o escribe a /support.'));
    if (result === 'none') return ctx.reply(NOT_RENEWING(l));
    await ctx.reply(
      [
        tx(l, '🔕 <b>Auto-renewal cancelled</b>', '🔕 <b>Renovación automática cancelada</b>'),
        '',
        access ? tx(l, 'You keep Premium until ', 'Mantienes Premium hasta el ') + `<b>${fmtShort(access.ends_at)}</b>.` : '',
        tx(l, 'You will not be charged again.', 'No se te volverá a cobrar.'),
      ].filter(Boolean).join('\n'),
      { parse_mode: 'HTML' },
    );
  });

  bot.command('stop', async (ctx) => {
    const sub = repo.getSubscriber(String(ctx.chat.id));
    if (sub) {
      repo.setBlocked(sub.id);
      repo.logEvent(sub.id, 'user.stopped', {});
    }
    await ctx.reply(tx(langOf(sub?.language), '👋 You will not receive more picks. Send /start to come back anytime.', '👋 No recibirás más picks. Envía /start para volver cuando quieras.'));
  });

  // --- Admin test commands (prototype) ------------------------------------------

  const admin = (id?: number) => id !== undefined && isAdmin(id);

  bot.command('help', async (ctx) => {
    const l = L(ctx);
    const lines =
      l === 'es'
        ? ['🚀 /start – elegir idioma y suscribirte', '📊 /stats – tus estadísticas', '⭐️ /subscription – Premium', '🫂 /invite – invita a amigos y gana picks gratis', '🗓 /recap – tu semana, lista para compartir', '🆘 /support – escríbenos: opiniones, problemas, ideas', '🔕 /stop – dejar de recibir picks']
        : ['🚀 /start – choose language and subscribe', '📊 /stats – latest stats', '⭐️ /subscription – Premium', '🫂 /invite – invite friends, earn free picks', '🗓 /recap – your week, ready to share', '🆘 /support – write to us: opinions, problems, ideas', '🔕 /stop – unsubscribe'];
    if (admin(ctx.from?.id)) {
      lines.push(
        '',
        '<b>Admin (testing)</b>',
        '🧪 /sim – simulation: send the next pick',
        '🧪 /batch – generate a mock batch and publish it',
        '📣 /publish – publish the engine’s latest batch',
        '📂 /open – list open picks with result buttons',
        '⚖️ /resolve &lt;pickId&gt; won|lost|void [score]',
        '🧾 /summary – force the summary post',
        '💰 /offer – warm-up + STAKE 10 offer now',
        '💬 /testimonials – approve shared comments',
        '🧠 /sales – what the sales agent has learned',
        '🛠 /admin – dashboard and controls (owners only)',
        '🎫 /tickets – support tickets waiting for an answer (owners only)',
        '👥 /users – every account with its key numbers',
        '👤 /user &lt;id or @username&gt; – everything about one account',
        '🔄 /poll – poll the engine for results',
      );
    }
    await ctx.reply(lines.join('\n'), { parse_mode: 'HTML' });
  });

  bot.command('batch', async (ctx) => {
    if (!admin(ctx.from?.id)) return;
    if (!(engine instanceof MockEngine)) return ctx.reply('Only available with ENGINE=mock.');
    const batch = engine.generateBatch();
    await ctx.reply(
      `🧪 Mock batch ${batch.id}: ${batch.picks.length} picks generated\n` +
        batch.picks.map((p) => `• @${p.odds.toFixed(2)} conf ${p.confidence}% ${p.homeTeam} vs ${p.awayTeam}`).join('\n'),
    );
    await publishAndReport(ctx.chat.id);
  });

  bot.command('publish', async (ctx) => {
    if (!admin(ctx.from?.id)) return;
    await publishAndReport(ctx.chat.id);
  });

  async function publishAndReport(chatId: number) {
    const report = await publisher.publishLatest();
    const text = report.skipped
      ? `⏭ Skipped: ${report.skipped}`
      : `📤 Published ${report.selected.length} picks from ${report.batchId} → ${report.deliveries} deliveries, ${report.errors} errors.`;
    await bot.api.sendMessage(chatId, text);
  }

  bot.command('open', async (ctx) => {
    if (!admin(ctx.from?.id)) return;
    const open = repo.openPublications();
    if (open.length === 0) return ctx.reply('No open picks.');
    for (const pub of open) {
      const pick = JSON.parse(pub.snapshot) as Pick;
      const kb = new InlineKeyboard()
        .text('✅ Won', `res:${pick.id}:won`)
        .text('✖️ Lost', `res:${pick.id}:lost`)
        .text('🔵 Draw', `res:${pick.id}:void`);
      await ctx.reply(`<code>${esc(pick.id)}</code>\n${esc(pick.homeTeam)} vs ${esc(pick.awayTeam)} — ${esc(pick.selection)} @${pick.odds.toFixed(2)}`, {
        parse_mode: 'HTML',
        reply_markup: kb,
      });
    }
  });

  bot.callbackQuery(/^res:([^:]+):(won|lost|void)$/, async (ctx) => {
    if (!admin(ctx.from.id)) return ctx.answerCallbackQuery('Admins only');
    const [, pickId, status] = ctx.match;
    const result = await applyResolution({ pickId: pickId!, status: status as Resolution['status'] });
    await ctx.answerCallbackQuery(result);
    await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
  });

  bot.command('resolve', async (ctx) => {
    if (!admin(ctx.from?.id)) return;
    const [pickId, status, score] = ctx.match.trim().split(/\s+/);
    if (!pickId || !['won', 'lost', 'void'].includes(status ?? '')) {
      return ctx.reply('Usage: /resolve <pickId> won|lost|void [score]');
    }
    await ctx.reply(await applyResolution({ pickId, status: status as Resolution['status'], score }));
  });

  async function applyResolution(res: Resolution): Promise<string> {
    if (engine instanceof MockEngine) engine.resolve(res);
    const out = await publisher.resolve(res);
    if (!out) return 'Pick not found or already resolved.';
    return `Resolved ${res.status}: ${out.replies} replies${out.summarySent ? ', summary posted' : ''}.`;
  }

  // --- Simulation: one pick at a time, resolved with the Win | Loss buttons ---------

  async function sendSimPick(chatId: number) {
    if (!(engine instanceof MockEngine)) {
      // Real engine: the next real pick of the latest batch this user has not received yet.
      const sub = repo.getSubscriber(String(chatId));
      if (!sub) return;
      const pick = await publisher.sendNextPickTo(sub);
      if (!pick) await bot.api.sendMessage(chatId, '⏳ You have every pick of the current batch. New picks arrive with the next batch.');
      return;
    }
    engine.generateBatch(6);
    const report = await publisher.publishLatest({ count: 1 });
    if (report.selected.length === 0) await bot.api.sendMessage(chatId, 'No pick passed the rules in this batch. Try /sim again.');
  }

  bot.command('sim', async (ctx) => {
    if (!admin(ctx.from?.id)) return;
    if (!repo.getSubscriber(String(ctx.chat.id))?.language) return ctx.reply('Send /start and choose a language first.');
    await sendSimPick(ctx.chat.id);
  });

  bot.callbackQuery(/^sim:([^:]+):(won|lost)$/, async (ctx) => {
    if (!admin(ctx.from.id)) return ctx.answerCallbackQuery('Admins only');
    const [, pickId, status] = ctx.match;
    const pub = repo.getPublicationByPick(pickId!);
    if (!pub || pub.status !== 'open') return ctx.answerCallbackQuery('Already resolved');
    await ctx.answerCallbackQuery(status === 'won' ? '✅ Win' : '✖️ Loss');
    // Remove the simulation buttons, keep the operator and Metrika buttons.
    await ctx
      .editMessageReplyMarkup({ reply_markup: pickKeyboard(JSON.parse(pub.snapshot) as Pick, metrikaUrl, false) })
      .catch(() => {});
    await applyResolution({ pickId: pickId!, status: status as Resolution['status'] });
    await ctx.reply('Simulation: send the next pick?', {
      reply_markup: new InlineKeyboard().text('▶️ Next pick', 'sim:next'),
    });
  });

  bot.callbackQuery('sim:next', async (ctx) => {
    if (!admin(ctx.from.id)) return ctx.answerCallbackQuery('Admins only');
    await ctx.answerCallbackQuery();
    await ctx.deleteMessage().catch(() => {});
    await sendSimPick(ctx.chat!.id);
  });

  bot.command('offer', async (ctx) => {
    if (!admin(ctx.from?.id)) return;
    const sub = repo.getSubscriber(String(ctx.chat.id));
    if (!sub?.language) return ctx.reply('Send /start and choose a language first.');
    sales.startWarmUp(sub, publisher.userStats(sub.id).run); // the job runner sends the steps
  });

  // --- Feedback after a paid pick settles: stars, then one written message, for the owners only ---

  /** Every owner sees each rating and each message as it arrives. */
  const feedbackToOwners = async (sub: { id: number; username: string | null; first_name: string | null; external_id: string }, fb: { product: string; result: string; stars: number | null; text: string | null }) => {
    const who = sub.username ? `@${sub.username}` : (sub.first_name ?? sub.external_id);
    const card = [
      `${'⭐'.repeat(fb.stars ?? 0)} <b>Feedback</b> · ${esc(PRODUCTS[fb.product as keyof typeof PRODUCTS]?.name ?? fb.product)} (${fb.result})`,
      `From ${esc(who)} (user ${sub.id})`,
      ...(fb.text ? ['', esc(fb.text)] : []),
    ].join('\n');
    for (const owner of config.adminIds) await bot.api.sendMessage(owner, card, { parse_mode: 'HTML' }).catch(() => undefined);
  };

  bot.callbackQuery(/^fb:(\d+):([1-5])$/, async (ctx) => {
    const sub = repo.getSubscriber(String(ctx.chat!.id));
    const rated = sub ? sales.rateFeedback(sub, Number(ctx.match[1]), Number(ctx.match[2])) : null;
    await ctx.answerCallbackQuery();
    if (!sub || !rated) return void (await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {}));
    await ctx.editMessageText(rated.html, { parse_mode: 'HTML' }).catch(() => {});
    await feedbackToOwners(sub, rated.feedback);
  });

  // --- Testimonials: real comments, shared only with consent and after admin approval ---

  bot.callbackQuery(/^testi:(\d+)$/, async (ctx) => {
    const sub = repo.getSubscriber(String(ctx.chat!.id));
    if (!sub) return ctx.answerCallbackQuery();
    repo.setAwaiting(sub.id, `testimonial:${ctx.match[1]}`);
    await ctx.answerCallbackQuery();
    await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
    await ctx.reply(
      tx(
        L(ctx),
        '✍️ Write it in one message.\n\nBy sending it you agree we may share it with other members, with your first name only.',
        '✍️ Escríbelo en un solo mensaje.\n\nAl enviarlo aceptas que lo compartamos con otros miembros, solo con tu nombre de pila.',
      ),
    );
  });

  bot.command('testimonials', async (ctx) => {
    if (!admin(ctx.from?.id)) return;
    const pending = repo.pendingTestimonials();
    if (pending.length === 0) return ctx.reply('No testimonials waiting for approval.');
    for (const t of pending) {
      await ctx.reply(`“${t.text}”\n— ${t.author}`, {
        reply_markup: new InlineKeyboard().text('✅ Approve', `tapprove:${t.id}`).text('🗑 Reject', `treject:${t.id}`),
      });
    }
  });

  bot.callbackQuery(/^t(approve|reject):(\d+)$/, async (ctx) => {
    if (!admin(ctx.from.id)) return ctx.answerCallbackQuery('Admins only');
    repo.setTestimonialApproved(Number(ctx.match[2]), ctx.match[1] === 'approve' ? 1 : -1);
    await ctx.answerCallbackQuery(ctx.match[1] === 'approve' ? 'Approved' : 'Rejected');
    await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
  });

  // "I'm in" / "Skip" under each pick: tells us which picks each user actually follows.
  bot.callbackQuery(/^pick:(like|dislike):(.+)$/, async (ctx) => {
    const sub = repo.getSubscriber(String(ctx.chat!.id));
    const [, vote, pickId] = ctx.match;
    if (sub) repo.logEvent(sub.id, 'pick.vote', { pickId, vote });
    // The choice stays on the pick: the tapped button gets a ✔️ at the end, the other goes back to normal.
    // Every other button (operator, Metrika) is kept as it is.
    const l = L(ctx);
    const rows = ctx.callbackQuery.message?.reply_markup?.inline_keyboard;
    if (rows) {
      const marked = rows.map((row) =>
        row.map((b) => {
          const data = 'callback_data' in b ? b.callback_data : undefined;
          if (data?.startsWith('pick:like:')) return { ...b, text: tx(l, '👍 I’m in', '👍 La juego') + (vote === 'like' ? ' ✔️' : '') };
          if (data?.startsWith('pick:dislike:')) return { ...b, text: tx(l, '👎 Skip', '👎 Paso') + (vote === 'dislike' ? ' ✔️' : '') };
          return b;
        }),
      );
      await ctx.editMessageReplyMarkup({ reply_markup: { inline_keyboard: marked } }).catch(() => {}); // same choice twice: nothing to change
    }
    // A pop-up in the middle of the screen: the small toast was too easy to miss.
    await ctx.answerCallbackQuery({
      text:
        vote === 'like'
          ? tx(L(ctx), "👍 Good luck! We'll tell you the result.", '👍 ¡Suerte! Te avisamos con el resultado.')
          : tx(L(ctx), '👎 Noted. The next pick is coming soon.', '👎 Anotado. El siguiente pick llega pronto.'),
      show_alert: true,
    });
  });

  bot.command('users', async (ctx) => {
    if (!admin(ctx.from?.id)) return;
    const lines = repo
      .allSubscribers()
      .slice(0, 40)
      .map((u) => {
        const p = buildProfile(repo, u);
        const name = u.username ? `@${u.username}` : (u.first_name ?? u.external_id);
        return (
          `<b>#${u.id}</b> ${esc(name)} · ${esc(u.state)}\n` +
          `   ${p.record.wins}W-${p.record.losses}L · ${fmtUnits(p.units.total)} · offers ${p.funnel.offers} → bought ${p.funnel.bought} · €${p.spent.total.toFixed(2)}`
        );
      });
    await ctx.reply([`👥 <b>Users (${repo.allSubscribers().length})</b>`, '', ...lines, '', 'Details: /user &lt;id or @username&gt;'].join('\n'), { parse_mode: 'HTML' });
  });

  bot.command('user', async (ctx) => {
    if (!admin(ctx.from?.id)) return;
    const q = ctx.match.trim();
    const u = q ? repo.findSubscriber(q) : repo.getSubscriber(String(ctx.chat.id));
    if (!u) return ctx.reply('User not found. Usage: /user <id or @username>');
    const e = engagementOf(repo, u);
    const engagement = [
      '',
      `${LEVEL_ICON[e.level]} <b>Engagement ${e.score}/100</b> · ${e.level}` + (e.trend ? ` · ${e.trend > 0 ? '▲' : '▼'}${Math.abs(e.trend)} in 7 days` : ''),
      `Attention ${e.parts.attention} · Betting ${e.parts.betting} · Buying ${e.parts.buying} · Recommending ${e.parts.recommending}`,
      `“I won too!” taps: ${e.wonToo}` + (e.idleDays !== null ? ` · last action ${e.idleDays === 0 ? 'today' : `${e.idleDays} d ago`}` : ''),
    ].join('\n');
    await ctx.reply(profileMessage(buildProfile(repo, u)) + engagement, { parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
  });

  bot.command('sales', async (ctx) => {
    if (!admin(ctx.from?.id)) return;
    // One message per experiment: variants sorted by chance of being the best.
    for (const { experiment: exp, variants } of sales.learningReport()) {
      const lines = variants
        .slice()
        .sort((a, b) => b.pBest - a.pBest)
        .map(
          (r) =>
            `<b>${esc(r.variant.id)}</b> · ${Math.round(r.pBest * 100)}% chance best\n` +
            `<i>${esc(r.variant.description)}</i>\n` +
            `Shown ${r.shown} · bought <b>${r.bought}</b> · lost ${r.failed} · open ${r.pending}\n` +
            `Conv <b>${Math.round(r.conversion * 100)}%</b>` +
            (exp.goal === 'revenue' ? ` · €${r.revenuePerOffer.toFixed(2)} per offer` : ''),
        );
      const mode = exp.mode === 'ab' ? 'A/B equal split' : `agent learns (${exp.goal})`;
      await ctx.reply([`🧪 <b>${esc(exp.description)}</b>  <i>${mode}</i>`, '', ...lines].join('\n\n'), { parse_mode: 'HTML' });
    }
  });

  bot.command('summary', async (ctx) => {
    if (!admin(ctx.from?.id)) return;
    const sub = repo.getSubscriber(String(ctx.chat.id));
    const sent = sub ? await publisher.maybeSendUserSummary(sub, true) : false;
    if (!sent) await ctx.reply('No resolved picks yet.');
  });

  bot.command('poll', async (ctx) => {
    if (!admin(ctx.from?.id)) return;
    await ctx.reply(`Polled: ${await publisher.pollResults()} resolved.`);
  });

  // Support tickets and owner answers (runs before the testimonial handler below).
  registerSupport(bot, repo, { drafter: supportDrafter, referralsPerGift: config.referralsPerGift });

  /**
   * A member writes something we did not ask for ("dame un pronóstico", "hola"). The bot does not
   * chat (owner, 2026-12-07): it says so and points to Metrika's AI, with one button.
   *   no language yet → the language choice
   *   never welcomed  → the welcome and the first pick (a flow that was cut short)
   *   anyone else     → the Metrika reply: with its clip once a day, as a short text otherwise
   * At most one answer every 30 seconds, and the short text at most every 5 minutes, so a burst of
   * messages does not become a burst of replies (and the same post is never sent twice in a row).
   */
  const answerFreeText = async (chatId: number, sub: NonNullable<ReturnType<Repo['getSubscriber']>>) => {
    if (sub.banned || sub.status === 'blocked') return;
    if (repo.hasEventSince(sub.id, 'reply.free_text', new Date(Date.now() - 30_000))) return;
    repo.logEvent(sub.id, 'reply.free_text', {});
    if (!sub.language) {
      await bot.api.sendMessage(chatId, '👋 Welcome to Metrika Picks!\n\nChoose your language · Elige tu idioma:', { reply_markup: languageKeyboard() });
      return;
    }
    const l = langOf(sub.language);
    if (sub.status === 'active' && !sub.activated_at && !repo.hasEventType(sub.id, 'user.welcomed')) return sendWelcome(chatId, sub.id, l);
    const withClip = !repo.hasEventSince(sub.id, 'reply.metrika', new Date(Date.now() - 86_400_000));
    if (!withClip && repo.hasEventSince(sub.id, 'reply.metrika.text', new Date(Date.now() - 5 * 60_000))) return;
    const html = metrikaReply(l);
    const reply_markup = track(sub, { inline_keyboard: metrikaReplyButtons(l) });
    const asText = async () => (await bot.api.sendMessage(chatId, html, { parse_mode: 'HTML', reply_markup, link_preview_options: { is_disabled: true } })).message_id;
    const ok = await publisher.deliver(
      sub,
      null,
      'text',
      async () => (withClip ? await sendClip(chatId, l, { caption: html, parse_mode: 'HTML', reply_markup }, 'ai').then((m) => m.message_id, asText) : asText()),
      { what: 'reply.metrika', clip: withClip },
    );
    if (ok) repo.logEvent(sub.id, withClip ? 'reply.metrika' : 'reply.metrika.text', {});
  };

  // Free text: the answer to the country question, a testimonial we asked for, or anything else.
  bot.on('message:text', async (ctx) => {
    const sub = repo.getSubscriber(String(ctx.chat.id));
    const awaiting = sub?.awaiting ?? '';
    // A country is a few words without numbers. Anything else ("dame un pronóstico cuota 1,50") is
    // the member talking to us: the question is dropped and they get an answer instead.
    const said = ctx.message.text.trim().replace(/\s+/g, ' ');
    const looksLikeCountry = said.length <= 40 && !/\d/.test(said) && said.split(' ').length <= 4;
    if (sub && awaiting.startsWith('country') && !looksLikeCountry && !said.startsWith('/')) {
      repo.setAwaiting(sub.id, null);
      if (awaiting === 'country:welcome') return sendWelcome(ctx.chat.id, sub.id, langOf(sub.language));
      return answerFreeText(ctx.chat.id, sub);
    }
    if (sub && awaiting.startsWith('country')) {
      const country = said.slice(0, 60);
      if (!country || country.startsWith('/')) return;
      repo.setCountry(sub.id, country);
      repo.setAwaiting(sub.id, null);
      repo.logEvent(sub.id, 'user.country', { country });
      const l = langOf(sub.language);
      await ctx.reply(tx(l, `✅ Thanks! Country saved: <b>${esc(country)}</b>`, `✅ ¡Gracias! País guardado: <b>${esc(country)}</b>`), { parse_mode: 'HTML' });
      if (awaiting === 'country:welcome') await sendWelcome(ctx.chat.id, sub.id, l);
      return;
    }
    // The message a buyer writes after rating a paid pick with stars.
    if (sub && awaiting.startsWith('feedback:') && !said.startsWith('/')) {
      const fb = sales.writeFeedback(sub, said);
      if (!fb) return answerFreeText(ctx.chat.id, sub);
      await ctx.reply(tx(langOf(sub.language), '🙏 <b>Thank you.</b> Our team has it.', '🙏 <b>Gracias.</b> Nuestro equipo ya lo tiene.'), { parse_mode: 'HTML' });
      await feedbackToOwners(sub, fb);
      return;
    }
    if (sub && !awaiting.startsWith('testimonial:')) return answerFreeText(ctx.chat.id, sub);
    if (!sub || !awaiting.startsWith('testimonial:')) return;
    repo.insertTestimonial({
      subscriberId: sub.id,
      publicationId: Number(awaiting.split(':')[1]) || null,
      author: ctx.from.first_name,
      text: ctx.message.text.slice(0, 280),
    });
    repo.setAwaiting(sub.id, null);
    await ctx.reply(tx(langOf(sub.language), '🙏 Thanks! We’ll share it once it’s reviewed.', '🙏 ¡Gracias! Lo compartiremos cuando lo revisemos.'));
  });

  bot.catch((err) => {
    const e = err.error;
    // What the member was doing, so the owners' alert says where to look: the command or the
    // kind of button, never what they wrote.
    const u = err.ctx.update;
    const what = u.callback_query?.data
      ? `button ${u.callback_query.data.split(':')[0]}`
      : u.message?.text?.startsWith('/')
        ? `command ${u.message.text.split(/[\s@]/)[0]}`
        : (Object.keys(u).find((k) => k !== 'update_id') ?? 'update');
    console.error(`Bot error (${what}):`, e instanceof GrammyError ? e.description : e);
  });

  /**
   * Members who chose a language in the last days but never got the welcome and first pick (the
   * older flow waited for the country answer, and many never gave it): they get them now. Once.
   */
  const welcomeOwed = async (): Promise<number> => {
    let n = 0;
    for (const sub of repo.unwelcomed(7)) {
      await sendWelcome(Number(sub.external_id), sub.id, langOf(sub.language)).catch((e) => console.error('owed welcome failed', e instanceof Error ? e.message : e));
      n++;
    }
    return n;
  };

  return { bot, sender, channelSender, activation, welcomeOwed, setSales: (s: Sales) => (sales = s), setSubscriptions: (m: SubscriptionManager) => (subscriptions = m), setRetention: (r: Retention) => (retention = r) };
}

export type ResolvedRow = { pick: Pick; status: Publication['status'] };
