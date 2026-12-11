import { InlineKeyboard } from 'grammy';
import type { Pick, Resolution, EngineRecord } from '../engine/types.js';
import type { Stats } from '../core/stats.js';
import type { Publication } from '../db/repo.js';
import type { OfferContext, PlansView, SummaryRow } from '../core/publisher.js';
import { PREMIUM, perDay } from '../core/plans.js';
import { PRODUCTS, discountPct, formatPrice, type Product } from '../core/products.js';
import { comboStakeFor, comboUnits, fmtUnits, singleStakeFor } from '../core/units.js';
import type { UserProfile } from '../core/profile.js';
import type { Offer } from '../db/repo.js';
import { fmtDateTime, fmtShort, tx, type Lang } from '../core/i18n.js';

/**
 * v1 message texts (English only, placeholders to refine). Kept in one file so
 * copy changes never touch the logic.
 */

/** The bot's command menu, as the member reads it. */
// What a visitor reads in the empty chat BEFORE pressing Start (Telegram limit: 512 characters),
// and the one-liner on the bot's profile and in shared links (limit: 120 characters).
// Every figure here is a public claim: keep it only while Metrika can prove it.
export function botDescription(l: Lang): string {
  return tx(
    l,
    [
      '🤖 Metrika is a frontier AI trained on the most up-to-date sports data in the world.',
      '',
      '📈 Proven yield above 20% across dozens of markets.',
      '🎓 Built by physics researchers from top universities.',
      '',
      'Here you get profitable, easy-to-follow bets every day.',
      '',
      '👇 Press START and get your first pick.',
    ].join('\n'),
    [
      '🤖 Metrika es una IA de vanguardia entrenada con los datos deportivos más actualizados del mundo.',
      '',
      '📈 Yield demostrado superior al 20% en decenas de mercados.',
      '🎓 Creada por investigadores de física de universidades de primer nivel.',
      '',
      'Aquí recibes apuestas rentables y fáciles de seguir, cada día.',
      '',
      '👇 Pulsa INICIAR y recibe tu primer pick.',
    ].join('\n'),
  );
}

export function botShortDescription(l: Lang): string {
  return tx(
    l,
    '🤖 The AI that beats the bookies · 📈 Yield +20% · 🎁 Free picks every day · 💰 Start winning today',
    '🤖 La IA que gana a las casas · 📈 Yield +20% · 🎁 Picks gratis cada día · 💰 Empieza a ganar hoy',
  );
}

export function commandMenu(l: Lang, simulation = false): Array<{ command: string; description: string }> {
  return [
    { command: 'start', description: tx(l, '🚀 Choose language and get picks', '🚀 Elegir idioma y recibir picks') },
    { command: 'stats', description: tx(l, '📊 Your stats', '📊 Tus estadísticas') },
    { command: 'subscription', description: tx(l, '⭐️ Premium: 5–10 picks + STAKE 10 daily', '⭐️ Premium: 5–10 picks + STAKE 10 al día') },
    { command: 'invite', description: tx(l, '🫂 Invite friends, earn free picks', '🫂 Invita a amigos y gana picks gratis') },
    { command: 'recap', description: tx(l, '🗓 Your week, ready to share', '🗓 Tu semana, lista para compartir') },
    { command: 'support', description: tx(l, '🆘 Write to us: opinions, problems, ideas', '🆘 Escríbenos: opiniones, problemas, ideas') },
    { command: 'stop', description: tx(l, '🔕 Stop receiving picks', '🔕 Dejar de recibir picks') },
    ...(simulation ? [{ command: 'sim', description: 'Simulation: next pick' }] : []),
    { command: 'help', description: tx(l, '❓ All commands', '❓ Todos los comandos') },
  ];
}

export const LANGUAGES = [
  { code: 'en', label: '🇬🇧 English' },
  { code: 'es', label: '🇪🇸 Español' },
  { code: 'it', label: '🇮🇹 Italiano' },
  { code: 'fr', label: '🇫🇷 Français' },
] as const;

export function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const pct = (n: number) => `${Number.isInteger(n) ? n.toFixed(1) : n}%`;
/**
 * The stake shown on a pick. A pick sent as STAKE 10 (sold, guarantee, gift or Premium's daily one)
 * says 10, whatever stake Metrika's feed gives it: the product is the stake.
 */
const stakeLabel = (pick: Pick, stake10: boolean) => (stake10 ? '10' : pct(pick.stakePct));
const RESPONSIBLE = (l: Lang) => tx(l, '🔞 <i>Play responsibly</i>', '🔞 <i>Juega con responsabilidad</i>');

/** First message after joining: real record, what the free service gives, and that a pick is coming now. */
export function welcomeMessage(record: EngineRecord | null, perBatch: number, l: Lang = 'en', pickComing = true): string {
  return [
    tx(l, '🤖 <b>WELCOME TO METRIKA</b>', '🤖 <b>BIENVENIDO A METRIKA</b>'),
    '',
    tx(
      l,
      'The AI that beats the bookies, trained on the most up-to-date sports data in the world.',
      'La IA que gana a las casas de apuestas, entrenada con los datos deportivos más actualizados del mundo.',
    ),
    '',
    ...(record
      ? [
          tx(
            l,
            `📊 Our last <b>${record.settled}</b> picks: <b>${record.wins} won</b> · ${record.losses} lost`,
            `📊 Nuestros últimos <b>${record.settled}</b> picks: <b>${record.wins} ganados</b> · ${record.losses} perdidos`,
          ),
          tx(l, `🎯 <b>${record.hitRate}%</b> hit rate`, `🎯 <b>${record.hitRate}%</b> de acierto`) +
            (record.roiPct !== undefined && record.roiPct > 0 ? ` · <b>+${record.roiPct}%</b> ROI` : ''),
          '',
        ]
      : []),
    tx(l, '<b>How it works:</b>', '<b>Cómo funciona:</b>'),
    tx(l, '1️⃣ We send you the <b>pick</b>', '1️⃣ Te enviamos el <b>pick</b>'),
    tx(l, '2️⃣ You place the <b>bet</b>', '2️⃣ Haces la <b>apuesta</b>'),
    tx(l, '3️⃣ We tell you the <b>result</b>', '3️⃣ Te avisamos del <b>resultado</b>'),
    '',
    tx(l, `🎁 <b>Free:</b> <b>${perBatch} picks</b> of every batch`, `🎁 <b>Gratis:</b> <b>${perBatch} picks</b> de cada tanda`),
    tx(l, '📈 Your own record: /stats', '📈 Tu propio historial: /stats'),
    ...(pickComing ? ['', tx(l, '👇 <b>Your first pick</b>', '👇 <b>Tu primer pick</b>')] : []),
  ].join('\n');
}

/**
 * The first message to members imported from ManyChat (owner's text, approved 2026-12-07; no /stop line,
 * owner's decision): sent as
 * the caption of the intro clip, then 2 picks follow. The record lines come from Metrika's live
 * record at the moment of sending; without a record they are left out, and a ROI only when positive.
 * Every claim here must stay provable. At most 1,024 characters (a caption's limit).
 */
export function activationPromo(record: EngineRecord | null, l: Lang = 'es'): string {
  const roi = record?.roiPct !== undefined && record.roiPct > 0 ? record.roiPct.toFixed(1) : null;
  return [
    tx(l, '🤖 <b>THIS BOT IS NOW METRIKA AI</b>', '🤖 <b>ESTE BOT AHORA ES METRIKA IA</b>'),
    '',
    tx(
      l,
      'You joined this bot a while ago. From today you get <b>Metrika</b>\'s picks here, the AI that beats the bookies.',
      'Hace un tiempo te uniste a este bot. Desde hoy aquí recibes los picks de <b>Metrika</b>, la IA que gana a las casas de apuestas.',
    ),
    '',
    ...(record
      ? [
          tx(
            l,
            `📊 Our last <b>${record.settled}</b> picks: <b>${record.wins} won</b> · ${record.losses} lost`,
            `📊 Nuestros últimos <b>${record.settled}</b> picks: <b>${record.wins} ganados</b> · ${record.losses} perdidos`,
          ),
          ...(roi ? [tx(l, `📈 <b>+${roi}%</b> return (ROI)`, `📈 <b>+${roi.replace('.', ',')}%</b> de rentabilidad (ROI)`)] : []),
          '',
        ]
      : []),
    tx(
      l,
      '❓ <b>Who built this AI?</b> Researchers from universities in the US and the UK, among them MIT and Berkeley, have worked on Metrika\'s calculation engine.',
      '❓ <b>¿Quién ha creado esta IA?</b> Investigadores de universidades de EE. UU. y Reino Unido, entre ellas el MIT y Berkeley, han trabajado en el motor de cálculo de Metrika.',
    ),
    '',
    tx(
      l,
      '🌐 At <b>metrika.tips</b> you have your sports analysis agent, fed with the same database Bet365 uses, which costs more than $20,000 a month.',
      '🌐 En <b>metrika.tips</b> tienes tu agente de análisis deportivo, alimentado con la misma base de datos que usa Bet365, que cuesta más de 20.000 $ al mes.',
    ),
    '',
    tx(
      l,
      '🧠 This AI knows everything about sport: it finds arbitrage opportunities, value bets and statistical errors in more than 20 sports.',
      '🧠 Esta IA lo sabe todo sobre deporte: encuentra oportunidades de arbitraje, apuestas de valor y fallos estadísticos en más de 20 deportes.',
    ),
    '',
    tx(l, '🎁 <b>To start, 2 free picks</b> 👇', '🎁 <b>Para empezar, 2 picks gratis</b> 👇'),
    '',
    tx(l, '🇪🇸 ¿Español? /start', '🇬🇧 English? /start'),
    tx(l, '🔞 Over 18 only. Bet responsibly.', '🔞 Solo mayores de 18. Juega con responsabilidad.'),
  ].join('\n');
}

/** The promo's buttons: Metrika's site (tagged for analytics) and the language choice. */
export function activationButtons(l: Lang = 'es'): { text: string; url?: string; callback_data?: string }[][] {
  return [
    [{ text: tx(l, '🌐 Visit Metrika.tips for free', '🌐 Visita Metrika.tips Gratis'), url: utm('https://www.metrika.tips', 'activation') }],
    [{ text: tx(l, '🌍 Change your language', '🌍 Cambia tu idioma'), callback_data: 'act:lang' }],
  ];
}

/**
 * The answer to anything a member writes that we did not ask for (owner's text, 2026-12-07): the bot
 * does not chat; Metrika's AI at metrika.tips does. Sent with the Metrika Intelligence clip and one
 * button. Exactly the owner's message: nothing is added to it.
 */
export function metrikaReply(l: Lang): string {
  return [
    tx(l, '🤖 <b>I don’t reply to messages here.</b>', '🤖 <b>Aquí no respondo a mensajes.</b>'),
    '',
    tx(
      l,
      'If you want to talk with an <b>AI expert in sports betting</b>, go to <b>www.metrika.tips</b>',
      'Si quieres hablar con una <b>IA experta en apuestas deportivas</b>, entra en <b>www.metrika.tips</b>',
    ),
  ].join('\n');
}

export function metrikaReplyButtons(l: Lang): { text: string; url: string }[][] {
  return [[{ text: tx(l, '🚀 GO TO METRIKA', '🚀 IR A METRIKA'), url: utm('https://www.metrika.tips', 'chat_reply') }]];
}

/** The campaign tag of every metrika.tips link: the running bot's username, set once it is known. */
let utmCampaign = 'metrika_publisher';
export function setUtmBot(username: string | undefined): void {
  if (username) utmCampaign = username.toLowerCase();
}

/**
 * Tags links to metrika.tips so Metrika's analytics can count visits and signups that come
 * from the bot: utm_source=telegram, utm_medium=bot, utm_campaign=<the bot's username> (which
 * bot), utm_content=<which kind of message>. No personal data goes in the link.
 */
export function utm(url: string, content: string): string {
  try {
    const u = new URL(url);
    if (!/(^|\.)metrika\.tips$/.test(u.hostname) || u.searchParams.has('utm_source')) return url;
    u.searchParams.set('utm_source', 'telegram');
    u.searchParams.set('utm_medium', 'bot');
    u.searchParams.set('utm_campaign', utmCampaign);
    u.searchParams.set('utm_content', content);
    return u.toString();
  } catch {
    return url;
  }
}

const METRIKA_CTA = (l: Lang) => tx(l, '🏆 Become a winner with Metrika Super AI', '🏆 Gana con la Super IA de Metrika');

export function metrikaButton(url: string, l: Lang = 'en', content = 'result'): InlineKeyboard {
  return new InlineKeyboard().url(METRIKA_CTA(l), utm(url, content));
}

export function pickKeyboard(pick: Pick, metrikaUrl: string, simulation: boolean, l: Lang = 'en'): InlineKeyboard {
  const kb = new InlineKeyboard();
  // Operator button only with a real link (Telegram rejects empty URLs).
  if (/^https?:\/\//.test(pick.operator.affiliateUrl)) {
    kb.url(tx(l, `🎯 Place your bet at ${pick.operator.name}`, `🎯 Apuesta en ${pick.operator.name}`), utm(pick.operator.affiliateUrl, 'pick_operator')).row();
  }
  kb.url(METRIKA_CTA(l), utm(metrikaUrl, 'pick'));
  // Which picks does this user actually play? (recorded per user)
  kb.row().text(tx(l, '👍 I’m in', '👍 La juego'), `pick:like:${pick.id}`).text(tx(l, '👎 Skip', '👎 Paso'), `pick:dislike:${pick.id}`);
  void simulation; // the test Loss / Win buttons were removed from picks: owners settle a pick with /resolve
  return kb;
}

export function pickPost(
  pick: Pick,
  metrikaUrl: string,
  simulation = false,
  product?: Product,
  l: Lang = 'en',
): { text: string; keyboard: InlineKeyboard } {
  if (pick.legs?.length) return { text: comboPost(pick, product, l), keyboard: pickKeyboard(pick, metrikaUrl, simulation, l) };
  const op = pick.operator;
  const lines = [
    ...(product ? [`⭐ <b>${esc(product.name)}</b>`, ''] : []),
    tx(l, `🚨 <b>Stake ${stakeLabel(pick, product?.kind === 'single')} | Odds ${pick.odds.toFixed(2)}</b>`, `🚨 <b>Stake ${stakeLabel(pick, product?.kind === 'single')} | Cuota ${pick.odds.toFixed(2)}</b>`),
    // Never "Confianza 0%" (owner): without a confidence the line is left out.
    ...(pick.confidence > 0 ? [tx(l, `📚 <b>Confidence ${pick.confidence}%</b>`, `📚 <b>Confianza ${pick.confidence}%</b>`)] : []),
    '',
    `👉 ${esc(pick.homeTeam)} vs ${esc(pick.awayTeam)} — ${esc(pick.market)}: ${esc(pick.selection)}`,
    `<i>${esc(pick.league)} · ${fmtDateTime(pick.kickoffAt, l)}</i>`,
    '',
    `<b>${tx(l, 'Analysis', 'Análisis')}:</b> ${esc(truncate(pick.analysis, 600))}`,
    '',
    /^https?:\/\//.test(op.affiliateUrl)
      ? tx(l, '🤑 Place your bet here: ', '🤑 Apuesta aquí: ') + `<a href="${esc(utm(op.affiliateUrl, 'pick_operator'))}">${esc(op.name)}</a>`
      : tx(l, '🤑 Place your bet at ', '🤑 Apuesta en ') + `<b>${esc(op.name)}</b>`,
  ];
  if (op.shortUrl) lines.push(esc(op.shortUrl));
  return { text: lines.join('\n'), keyboard: pickKeyboard(pick, metrikaUrl, simulation, l) };
}

const NUM = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣'];

/** Combo post: every selection with its odds, then how to bet it (combo low stake + stake 10 singles). */
function comboPost(combo: Pick, product: Product | undefined, l: Lang): string {
  const name = product?.name ?? tx(l, 'COMBO', 'COMBINADA');
  const legs = combo.legs ?? [];
  const p = product ?? PRODUCTS.superodds;
  const cu = comboStakeFor(p, combo.odds);
  return [
    `🚀 <b>${esc(name)} @${combo.odds.toFixed(2)}</b>`,
    '',
    ...legs.flatMap((leg, i) => [
      `${NUM[i] ?? `${i + 1}.`} <b>@${leg.odds.toFixed(2)} · Stake ${singleStakeFor(p, leg.odds)}</b>  ${esc(leg.homeTeam)} – ${esc(leg.awayTeam)}`,
      `      ${esc(leg.selection)} <i>(${esc(leg.market)})</i> · ${fmtDateTime(leg.kickoffAt, l)}`,
    ]),
    '',
    tx(l, '📋 <b>HOW TO BET</b>', '📋 <b>CÓMO APOSTAR</b>'),
    tx(l, `• The combo of all ${legs.length} @${combo.odds.toFixed(2)}: <b>Stake ${cu}</b> (big odds, low stake)`, `• La combinada de las ${legs.length} @${combo.odds.toFixed(2)}: <b>Stake ${cu}</b> (cuota alta, stake bajo)`),
    tx(l, '• Each selection as a single: <b>the stake next to it</b> (lower odds, high stake)', '• Cada selección como simple: <b>el stake que tiene al lado</b> (cuota baja, stake alto)'),
    '',
    RESPONSIBLE(l),
  ].join('\n');
}

/** Units breakdown of a resolved combo, line by line. */
function unitsLines(combo: Pick, product: Product | undefined, l: Lang): string[] {
  if (!product || !combo.legs) return [];
  const u = comboUnits(combo.legs, product);
  const icon = (st: string) => (st === 'won' ? '✅' : st === 'lost' ? '✖️' : '🔵');
  return [
    tx(l, '📊 <b>Your units</b>', '📊 <b>Tus unidades</b>'),
    ...u.singles.map((s) => `${icon(s.leg.status)} @${s.leg.odds.toFixed(2)} (${s.stake}u) ${esc(s.leg.homeTeam)} – ${esc(s.leg.awayTeam)}: <b>${fmtUnits(s.units)}</b>`),
    `${icon(u.combo.status)} ${tx(l, 'Combo', 'Combinada')} @${u.combo.odds.toFixed(2)} (${u.combo.stake}u): <b>${fmtUnits(u.combo.units)}</b>`,
    `💰 <b>Total: ${fmtUnits(u.total)}</b>`,
  ];
}

/** On a loss: show the record when the user is still winning overall. */
function stillWinningLines(stats: Stats, l: Lang): string[] {
  if (stats.total === 0 || stats.wins <= stats.losses) return [];
  return [
    tx(l, `📊 Still winning: <b>${stats.wins}/${stats.total}</b> (${stats.rate}%)`, `📊 Seguimos ganando: <b>${stats.wins}/${stats.total}</b> (${stats.rate}%)`) +
      (stats.best >= 3 ? tx(l, ` · best run <b>${stats.best} in a row</b>`, ` · mejor racha <b>${stats.best} seguidas</b>`) : ''),
  ];
}

export function resultReply(
  pick: Pick,
  status: Resolution['status'],
  stats: Stats,
  metrikaUrl: string,
  product?: Product,
  l: Lang = 'en',
): { lead?: string; text: string; keyboard?: InlineKeyboard } {
  const units = unitsLines(pick, product, l);
  if (status === 'lost') {
    const extra = [...units, ...stillWinningLines(stats, l)];
    return { text: [tx(l, '✖️ <b>LOST</b>', '✖️ <b>PERDIDA</b>'), ...(extra.length ? ['', ...extra] : [])].join('\n') };
  }
  if (status === 'void') return { text: [tx(l, '🔵 <b>DRAW</b>', '🔵 <b>NULA</b>'), ...(units.length ? ['', ...units] : [])].join('\n') };
  const title = product ? esc(product.name) : `STAKE ${pct(pick.stakePct)}`;
  return {
    // A lone emoji is shown large by Telegram: it goes first, as the reply to the pick.
    lead: '✅',
    text: [
      tx(l, `✅ <b>WINNER — ${title} ODDS ${pick.odds.toFixed(2)}</b>`, `✅ <b>GANADA — ${title} CUOTA ${pick.odds.toFixed(2)}</b>`),
      '',
      ...(units.length ? [...units, ''] : []),
      tx(l, `📊 Streak ${stats.wins}/${stats.total} ✅`, `📊 Racha ${stats.wins}/${stats.total} ✅`),
    ].join('\n'),
    keyboard: metrikaButton(metrikaUrl, l),
  };
}

/** Offer message. The counter and deadline are real: taken = actual purchases, deadline = when the offer closes. */
export function offerPost(offer: Offer, product: Product, ctx: OfferContext, l: Lang = 'en'): { text: string; keyboard: InlineKeyboard } {
  const closes = new Date(offer.deadline).toISOString().slice(11, 16);
  const head =
    offer.reason === 'streak'
      ? (ctx.headline ?? tx(l, `🔥 <b>${ctx.run} WINS IN A ROW</b>. Your turn.`, `🔥 <b>${ctx.run} VICTORIAS SEGUIDAS</b>. Te toca.`))
      : tx(l, '✅ <b>YOU WON</b>. Go again?', '✅ <b>HAS GANADO</b>. ¿Repetimos?');
  const left = offer.cap - ctx.taken;
  const combo = product.kind === 'combo' ? tx(l, ' · combo + stake 10 singles', ' · combinada + simples stake 10') : '';
  const text = [
    head,
    '',
    `⭐ <b>${esc(product.name)}</b>`,
    (product.kind === 'combo' && ctx.odds
      ? `🎯 ${tx(l, 'Odds', 'Cuota')} <b>@${ctx.odds.toFixed(2)}</b>`
      : `🎯 ${tx(l, 'Odds', 'Cuota')} <b>${product.minOdds.toFixed(2)}–${product.maxOdds.toFixed(2)}</b>`) + combo,
    '',
    ...priceLines(ctx.price, offer.currency, ctx.referencePrice, l),
    ...(product.guarantee
      ? [tx(l, `🔐 <b>GUARANTEE:</b> ${esc(product.guarantee)}`, '🔐 <b>GARANTÍA:</b> ¿Falla? Pide tu STAKE 10 GRATIS')]
      : []),
    '',
    tx(l, `👥 <b>${left} of ${offer.cap}</b> places left`, `👥 ${left === 1 ? 'Queda' : 'Quedan'} <b>${left} de ${offer.cap}</b> plazas`),
    tx(l, `⏰ Closes <b>${closes} UTC</b>`, `⏰ Cierra a las <b>${closes} UTC</b>`),
    '',
    RESPONSIBLE(l),
  ].join('\n');
  const kb = new InlineKeyboard();
  if (ctx.checkout.url) kb.url(ctx.checkout.text, ctx.checkout.url).row().text(tx(l, '✅ I’ve paid', '✅ Ya he pagado'), `paid:${offer.id}`);
  else kb.text(ctx.checkout.text, ctx.checkout.data!);
  kb.row().text(tx(l, 'Not now', 'Ahora no'), `decline:${offer.id}`);
  return { text, keyboard: kb };
}

/** Price block: opportunity price, the usual price struck through and the discount. */
function priceLines(price: number, currency: string, reference: number | undefined, l: Lang): string[] {
  const off = discountPct(reference, price);
  if (off === null || !reference) return [`💰 <b>${formatPrice(price, currency)}</b>`];
  return [
    tx(l, '💰 Opportunity price: ', '💰 Precio de oferta: ') + `<b>${formatPrice(price, currency)}</b>  🔥 <b>-${off}%</b>`,
    tx(l, '      Usual price: ', '      Precio habitual: ') + `<s>${formatPrice(reference, currency)}</s>`,
  ];
}

const ICON: Record<Publication['status'], string> = { won: '✅', lost: '✖️', void: '🔵', open: '⏳' };

/**
 * Each line links to the bot with a deep link (t.me/<bot>?start=p<publicationId>).
 * Telegram has no links to single messages in a private bot chat, so tapping the
 * line makes the bot reply to the original pick post, which the user can jump to.
 */
export function summaryPost(window: SummaryRow[], stats: Stats, botUsername: string, l: Lang = 'en'): string {
  return [
    tx(l, '📊 <b>SUMMARY</b>', '📊 <b>RESUMEN</b>'),
    '',
    tx(l, '• Our work speaks for itself, and the results prove it.', '• Nuestro trabajo habla por sí solo, y los resultados lo demuestran.'),
    '',
    ...window.map(
      ({ publicationId, pick, status, stake10 }) =>
        `${ICON[status]} <a href="https://t.me/${botUsername}?start=p${publicationId}">Stake ${stakeLabel(pick, !!stake10)} ${tx(l, 'Odds', 'Cuota')} ${pick.odds.toFixed(2)}</a>`,
    ),
    '',
    tx(l, `📊 <b>SUMMARY ${stats.wins}/${stats.total} ✅  HIT RATE ${stats.rate}% 📈</b>`, `📊 <b>RESUMEN ${stats.wins}/${stats.total} ✅  ACIERTO ${stats.rate}% 📈</b>`),
  ].join('\n');
}

/**
 * A pick told in a few lines, for a member who taps it in a summary when their own copy of the
 * post is gone (they deleted it or emptied the chat): the bot cannot point at it, so it says so
 * and tells the pick, with the same result mark as the summary line.
 */
export function pickGone(pick: Pick, status: Publication['status'], l: Lang = 'en'): string {
  const odds = (p: Pick) => `${tx(l, 'Odds', 'Cuota')} ${p.odds.toFixed(2)}`;
  const one = (p: Pick) => `<b>${esc(p.homeTeam)} – ${esc(p.awayTeam)}</b> · ${esc(p.market)}: ${esc(p.selection)} · ${odds(p)}`;
  return [
    tx(l, 'That post is no longer in this chat. This was the pick:', 'Ese mensaje ya no está en este chat. Este era el pick:'),
    '',
    pick.legs?.length ? `${ICON[status]} <b>${tx(l, 'Combo', 'Combinada')}</b> · ${odds(pick)}` : `${ICON[status]} ${one(pick)}`,
    ...(pick.legs ?? []).map((leg) => `• ${one(leg)}`),
  ].join('\n');
}

export function statsMessage(stats: Stats, last: Array<{ pick: Pick; status: Publication['status'] }>, l: Lang = 'en', all?: Stats): string {
  if (stats.total + stats.draws === 0) return tx(l, '📊 No results yet. Your first picks are on the way.', '📊 Aún no hay resultados. Tus primeros picks están en camino.');
  return [
    tx(l, '📊 <b>Latest stats</b>', '📊 <b>Tus estadísticas</b>'),
    '',
    stats.total ? tx(l, `Streak: ${stats.wins}/${stats.total} ✅  (hit rate ${stats.rate}%)`, `Racha: ${stats.wins}/${stats.total} ✅  (acierto ${stats.rate}%)`) : '',
    all && all.total ? tx(l, `All picks: ${all.wins}/${all.total}  (hit rate ${all.rate}%)`, `Todos los picks: ${all.wins}/${all.total}  (acierto ${all.rate}%)`) : '',
    tx(l, `Current run: ${stats.run} win${stats.run === 1 ? '' : 's'} in a row`, `Racha actual: ${stats.run} ${stats.run === 1 ? 'victoria' : 'victorias seguidas'}`),
    stats.draws ? tx(l, `Draws: ${stats.draws} 🔵`, `Nulas: ${stats.draws} 🔵`) : '',
    '',
    tx(l, 'Last results:', 'Últimos resultados:'),
    ...last.map(({ pick, status }) => `${ICON[status]} ${esc(pick.homeTeam)} vs ${esc(pick.awayTeam)} @${pick.odds.toFixed(2)}`),
    '',
    tx(l, 'Want every pick with full analysis? Go to Metrika 👇', '¿Quieres todos los picks con análisis completo? Entra en Metrika 👇'),
  ]
    .filter((line, i, arr) => !(line === '' && arr[i - 1] === ''))
    .join('\n');
}

/** A plan's name as the member reads it. */
export function planLabel(plan: { id: string; label: string }, l: Lang): string {
  if (l !== 'es') return plan.label;
  return plan.id === 'premium-week' ? 'Semanal' : plan.id === 'premium-month' ? 'Mensual' : plan.id === 'premium-day' ? 'Pase de 1 día' : plan.label;
}

/** Premium: the status when it is active (no buy buttons), otherwise the plans with one pay button each. */
export function plansPost(view: PlansView, l: Lang = 'en'): { text: string; keyboard: InlineKeyboard } {
  const kb = new InlineKeyboard();
  // Premium active: status only (no buy buttons, no checkout created).
  if (view.activeUntil) {
    const days = Math.floor(Math.max(0, (Date.parse(view.activeUntil) - Date.now()) / 86_400_000));
    const left =
      days < 1
        ? tx(l, '<b>less than a day</b>', '<b>menos de un día</b>')
        : tx(l, `<b>${days} day${days === 1 ? '' : 's'}</b>`, `<b>${days} día${days === 1 ? '' : 's'}</b>`);
    const r = view.renewing;
    const lines = r
      ? [
          tx(l, '💎 <b>YOU ARE PREMIUM</b>', '💎 <b>ERES PREMIUM</b>'),
          '',
          tx(l, `🔁 <b>${planLabel(r.plan, l)}</b> · renews automatically`, `🔁 <b>${planLabel(r.plan, l)}</b> · se renueva automáticamente`),
          tx(l, '📅 Next renewal: ', '📅 Próxima renovación: ') + `<b>${fmtShort(r.nextCharge)}</b> · <b>${formatPrice(r.plan.price, r.plan.currency)}</b>`,
          tx(l, `⏳ ${left} left in this period`, `⏳ ${days === 1 ? 'Queda' : 'Quedan'} ${left} de este periodo`),
          ...(r.pastDue
            ? ['', tx(l, '⚠️ <b>The last renewal payment failed.</b> Kunfupay will try again.', '⚠️ <b>El último pago de renovación ha fallado.</b> Kunfupay lo volverá a intentar.')]
            : []),
          '',
          tx(
            l,
            '<i>Cancel the renewal anytime: you keep Premium until the end of the period you paid.</i>',
            '<i>Cancela la renovación cuando quieras: mantienes Premium hasta el final del periodo pagado.</i>',
          ),
        ]
      : [
          tx(l, '💎 <b>YOU ARE PREMIUM</b>', '💎 <b>ERES PREMIUM</b>'),
          '',
          tx(l, '📅 Active until ', '📅 Activo hasta el ') + `<b>${fmtShort(view.activeUntil)}</b>`,
          tx(l, `⏳ ${left} left`, `⏳ ${days === 1 ? 'Queda' : 'Quedan'} ${left}`),
          '',
          tx(l, 'It will not renew by itself.', 'No se renueva solo.'),
        ];
    if (r) kb.text(tx(l, '🔕 Cancel auto-renewal', '🔕 Cancelar renovación'), 'subcancel:ask');
    else kb.text(tx(l, '💎 Keep Premium', '💎 Seguir en Premium'), 'plans:buy');
    return { text: lines.join('\n'), keyboard: kb };
  }
  const head =
    view.reason === 'ended'
      ? [tx(l, '⌛ <b>YOUR PREMIUM HAS ENDED</b>', '⌛ <b>TU PREMIUM HA TERMINADO</b>'), '', tx(l, 'Keep the full experience:', 'Sigue con la experiencia completa:')]
      : [`💎 <b>${PREMIUM.name}</b>`];
  const per = (days: number) => (days === 7 ? tx(l, 'week', 'semana') : days === 30 ? tx(l, 'month', 'mes') : tx(l, `${days} days`, `${days} días`));
  const text = [
    ...head,
    '',
    tx(l, '✅ <b>5–10 picks</b> every day', '✅ <b>5–10 picks</b> cada día'),
    tx(l, '✅ <b>1 STAKE 10</b> every day, included', '✅ <b>1 STAKE 10</b> cada día, incluido'),
    '',
    ...view.plans.map(({ plan }) =>
      plan.recurring
        ? `🔁 <b>${planLabel(plan, l)}</b> · <b>${formatPrice(plan.price, plan.currency)}</b>/${per(plan.days)}  <i>(${formatPrice(perDay(plan), plan.currency)}/${tx(l, 'day', 'día')})</i>`
        : `▪️ <b>${planLabel(plan, l)}</b> · <b>${formatPrice(plan.price, plan.currency)}</b>  <i>(${tx(l, 'one time', 'pago único')})</i>`,
    ),
    '',
    tx(
      l,
      '<i>Weekly and Monthly renew automatically. Cancel anytime with /subscription.</i>',
      '<i>Semanal y Mensual se renuevan automáticamente. Cancela cuando quieras con /subscription.</i>',
    ),
    RESPONSIBLE(l),
  ].join('\n');
  for (const { checkout } of view.plans) {
    if (checkout.url) kb.url(checkout.text, checkout.url).row();
    else kb.text(checkout.text, checkout.data!).row();
  }
  return { text, keyboard: kb };
}

function truncate(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

/** Admin view of one account: everything we know, grouped. */
export function profileMessage(p: UserProfile): string {
  const u = p.sub;
  const name = [u.first_name, u.last_name].filter(Boolean).join(' ') || '—';
  const list = (o: Record<string, number>) => Object.entries(o).map(([k, v]) => `${k} ×${v}`).join(', ') || '—';
  return [
    `👤 <b>#${u.id} ${esc(name)}</b>${u.username ? ` · @${esc(u.username)}` : ''}`,
    `<i>${p.tags.map(esc).join(' · ') || 'no tags yet'}</i>`,
    '',
    '<b>Profile</b>',
    `State: ${esc(u.state)} · status: ${esc(u.status)}`,
    `Language: ${esc(u.language ?? '—')} (Telegram app: ${esc(u.tg_language ?? '—')})`,
    `Country: ${esc(u.country ?? '—')} · region: ${esc(u.region ?? '—')}`,
    `Joined: ${u.created_at.slice(0, 16)} UTC (${p.daysSinceJoin} days ago) · source: ${esc(u.source ?? '—')}`,
    `Last seen: ${p.lastSeen ? p.lastSeen.slice(0, 16) + ' UTC' : '—'}`,
    `Most active hours (UTC): ${p.activeHours.length ? p.activeHours.map((h) => `${h}h`).join(', ') : '—'}`,
    '',
    '<b>Picks</b>',
    `Record: <b>${p.record.wins}W-${p.record.losses}L</b>${p.record.draws ? `-${p.record.draws}D` : ''} (${p.record.rate}%) · open ${p.record.open}`,
    `Run now: ${p.record.run} · best run: ${p.record.best}`,
    `Units: <b>${fmtUnits(p.units.total)}</b> (free ${fmtUnits(p.units.free)}, paid ${fmtUnits(p.units.paid)})`,
    `Follows: 👍 ${p.follows.in} · 👎 ${p.follows.skip}` +
      (p.follows.markets.length ? ` · likes ${p.follows.markets.map(esc).join(', ')}` : '') +
      (p.follows.leagues.length ? ` · ${p.follows.leagues.map(esc).join(', ')}` : ''),
    '',
    '<b>Sales</b>',
    `Offers: ${p.funnel.offers} → bought <b>${p.funnel.bought}</b>, declined ${p.funnel.declined}, expired ${p.funnel.expired} (${p.funnel.conversion}%)`,
    `Spent: <b>${formatPrice(p.spent.total, p.spent.currency)}</b> in ${p.spent.purchases} purchase(s) · ${esc(list(p.spent.byProduct))}`,
    `First / last purchase: ${p.spent.firstAt?.slice(0, 16) ?? '—'} / ${p.spent.lastAt?.slice(0, 16) ?? '—'}`,
    `Guarantees: offered ${p.guarantees.offered}, claimed ${p.guarantees.claimed}`,
    `Premium: ${p.premium.activeUntil ? `<b>active</b> until ${p.premium.activeUntil.slice(0, 16).replace('T', ' ')} UTC` : 'no'} · plans bought: ${p.premium.plans} · days: ${p.premium.days}`,
    '',
    '<b>Engagement</b>',
    `Invited friends: ${p.referrals.joined} · gifts won: ${p.referrals.gifts} · invited by: ${p.referrals.invitedBy ? `#${p.referrals.invitedBy}` : '—'}`,
    `Commands: ${esc(list(p.activity.commands))}`,
    `Button taps: ${p.activity.taps} · messages: ${p.activity.messages} · share menus opened: ${p.activity.shares}`,
    ...(p.activity.lastMessages.length ? [`Last messages: ${p.activity.lastMessages.map((m) => `“${esc(truncate(m, 60))}”`).join(' · ')}`] : []),
  ].join('\n');
}
