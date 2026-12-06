import { InlineKeyboard } from 'grammy';
import type { Pick, Resolution, EngineRecord } from '../engine/types.js';
import type { Stats } from '../core/stats.js';
import type { Publication } from '../db/repo.js';
import type { OfferContext, PlansView, SummaryRow } from '../core/publisher.js';
import { PREMIUM, perDay } from '../core/plans.js';
import { discountPct, formatPrice, type Product } from '../core/products.js';
import { comboUnits, fmtUnits } from '../core/units.js';
import type { UserProfile } from '../core/profile.js';
import type { Offer } from '../db/repo.js';

/**
 * v1 message texts (English only, placeholders to refine). Kept in one file so
 * copy changes never touch the logic.
 */

export const LANGUAGES = [
  { code: 'en', label: '🇬🇧 English' },
  { code: 'es', label: '🇪🇸 Español' },
  { code: 'it', label: '🇮🇹 Italiano' },
  { code: 'fr', label: '🇫🇷 Français' },
] as const;

export function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const pct = (n: number) => `${Number.isInteger(n) ? n.toFixed(1) : n}%`;

/** First message after joining: real record, what the free service gives, and that a pick is coming now. */
export function welcomeMessage(record: EngineRecord | null, perBatch: number): string {
  return [
    '✅ <b>YOU’RE IN!</b>',
    '',
    ...(record
      ? [
          `📊 Our last <b>${record.settled}</b> picks: <b>${record.wins} won</b> · ${record.losses} lost`,
          `🎯 <b>${record.hitRate}%</b> hit rate` + (record.roiPct !== undefined && record.roiPct > 0 ? ` · <b>+${record.roiPct}%</b> ROI` : ''),
          '',
        ]
      : []),
    '<b>Free for you:</b>',
    `🚨 The top <b>${perBatch} picks</b> of every batch, with analysis`,
    '✅ The <b>result</b> under each pick',
    '📈 Your own record: /stats',
    '',
    '👇 <b>Your first pick</b>',
  ].join('\n');
}

export function metrikaButton(url: string): InlineKeyboard {
  return new InlineKeyboard().url('🏆 Become a winner with Metrika Super IA', url);
}

export function pickKeyboard(pick: Pick, metrikaUrl: string, simulation: boolean): InlineKeyboard {
  const kb = new InlineKeyboard();
  // Operator button only with a real link (Telegram rejects empty URLs).
  if (/^https?:\/\//.test(pick.operator.affiliateUrl)) kb.url(`🎯 Place your bet at ${pick.operator.name}`, pick.operator.affiliateUrl).row();
  kb.url('🏆 Become a winner with Metrika Super IA', metrikaUrl);
  // Which picks does this user actually play? (recorded per user)
  kb.row().text('👍 I’m in', `pick:like:${pick.id}`).text('👎 Skip', `pick:dislike:${pick.id}`);
  if (simulation) kb.row().text('✖️ Loss', `sim:${pick.id}:lost`).text('✅ Win', `sim:${pick.id}:won`);
  return kb;
}

export function pickPost(
  pick: Pick,
  metrikaUrl: string,
  simulation = false,
  product?: Product,
): { text: string; keyboard: InlineKeyboard } {
  if (pick.legs?.length) return { text: comboPost(pick, product), keyboard: pickKeyboard(pick, metrikaUrl, simulation) };
  const op = pick.operator;
  const lines = [
    ...(product ? [`⭐ <b>${esc(product.name)}</b>`, ''] : []),
    `🚨 <b>Stake ${pct(pick.stakePct)} | Odds ${pick.odds.toFixed(2)}</b>`,
    `📚 <b>Confidence ${pick.confidence}%</b>`,
    '',
    `👉 ${esc(pick.homeTeam)} vs ${esc(pick.awayTeam)} — ${esc(pick.market)}: ${esc(pick.selection)}`,
    `<i>${esc(pick.league)} · ${formatKickoff(pick.kickoffAt)}</i>`,
    '',
    `<b>Analysis:</b> ${esc(truncate(pick.analysis, 600))}`,
    '',
    /^https?:\/\//.test(op.affiliateUrl)
      ? `🤑 Place your bet here: <a href="${esc(op.affiliateUrl)}">${esc(op.name)}</a>`
      : `🤑 Place your bet at <b>${esc(op.name)}</b>`,
  ];
  if (op.shortUrl) lines.push(esc(op.shortUrl));
  return { text: lines.join('\n'), keyboard: pickKeyboard(pick, metrikaUrl, simulation) };
}

const NUM = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣'];

/** Combo post: every selection with its odds, then how to bet it (combo low stake + stake 10 singles). */
function comboPost(combo: Pick, product?: Product): string {
  const name = product?.name ?? 'COMBO';
  const legs = combo.legs ?? [];
  return [
    `🚀 <b>${esc(name)} @${combo.odds.toFixed(2)}</b>`,
    '',
    ...legs.flatMap((l, i) => [
      `${NUM[i] ?? `${i + 1}.`} <b>@${l.odds.toFixed(2)}</b>  ${esc(l.homeTeam)} – ${esc(l.awayTeam)}`,
      `      ${esc(l.selection)} <i>(${esc(l.market)})</i> · ${formatKickoff(l.kickoffAt)}`,
    ]),
    '',
    '📋 <b>HOW TO BET</b>',
    `• The combo of all ${legs.length}: <b>${product?.comboStakeUnits ?? 1}u</b> (low stake, big odds)`,
    `• Each selection as a single: <b>${product?.singleStakeUnits ?? 10}u</b> (stake 10)`,
    '',
    '🔞 <i>Play responsibly</i>',
  ].join('\n');
}

/** Units breakdown of a resolved combo, line by line. */
function unitsLines(combo: Pick, product?: Product): string[] {
  if (!product || !combo.legs) return [];
  const u = comboUnits(combo.legs, product);
  const icon = (st: string) => (st === 'won' ? '✅' : st === 'lost' ? '✖️' : '🔵');
  return [
    '📊 <b>Your units</b>',
    ...u.singles.map((s) => `${icon(s.leg.status)} @${s.leg.odds.toFixed(2)} ${esc(s.leg.homeTeam)} – ${esc(s.leg.awayTeam)}: <b>${fmtUnits(s.units)}</b>`),
    `${icon(u.combo.status)} Combo @${u.combo.odds.toFixed(2)} (${u.combo.stake}u): <b>${fmtUnits(u.combo.units)}</b>`,
    `💰 <b>Total: ${fmtUnits(u.total)}</b>`,
  ];
}

/** On a loss: show the record when the user is still winning overall. */
function stillWinningLines(stats: Stats): string[] {
  if (stats.total === 0 || stats.wins <= stats.losses) return [];
  return [`📊 Still winning: <b>${stats.wins}/${stats.total}</b> (${stats.rate}%)` + (stats.best >= 3 ? ` · best run <b>${stats.best} in a row</b>` : '')];
}

export function resultReply(
  pick: Pick,
  status: Resolution['status'],
  stats: Stats,
  metrikaUrl: string,
  product?: Product,
): { lead?: string; text: string; keyboard?: InlineKeyboard } {
  const units = unitsLines(pick, product);
  if (status === 'lost') {
    const extra = [...units, ...stillWinningLines(stats)];
    return { text: ['✖️ <b>LOST</b>', ...(extra.length ? ['', ...extra] : [])].join('\n') };
  }
  if (status === 'void') return { text: ['🔵 <b>DRAW</b>', ...(units.length ? ['', ...units] : [])].join('\n') };
  const title = product ? esc(product.name) : `STAKE ${pct(pick.stakePct)}`;
  return {
    // A lone emoji is shown large by Telegram: it goes first, as the reply to the pick.
    lead: '✅',
    text: [
      `✅ <b>WINNER — ${title} ODDS ${pick.odds.toFixed(2)}</b>`,
      '',
      ...(units.length ? [...units, ''] : []),
      `📊 Streak ${stats.wins}/${stats.total} ✅`,
    ].join('\n'),
    keyboard: metrikaButton(metrikaUrl),
  };
}

/** Offer message. The counter and deadline are real: taken = actual purchases, deadline = when the offer closes. */
export function offerPost(offer: Offer, product: Product, ctx: OfferContext): { text: string; keyboard: InlineKeyboard } {
  const closes = new Date(offer.deadline).toUTCString().slice(17, 22);
  const head =
    offer.reason === 'streak'
      ? (ctx.headline ?? `🔥 <b>${ctx.run} WINS IN A ROW</b>. Your turn.`)
      : '✅ <b>YOU WON</b>. Go again?';
  const left = offer.cap - ctx.taken;
  const text = [
    head,
    '',
    `⭐ <b>${esc(product.name)}</b>`,
    (product.kind === 'combo' && ctx.odds
      ? `🎯 Odds <b>@${ctx.odds.toFixed(2)}</b>`
      : `🎯 Odds <b>${product.minOdds.toFixed(2)}–${product.maxOdds.toFixed(2)}</b>`) + (product.kind === 'combo' ? ' · combo + stake 10 singles' : ''),
    '',
    ...priceLines(ctx.price, offer.currency, ctx.referencePrice),
    ...(product.guarantee ? [`🔐 <b>GUARANTEE:</b> ${esc(product.guarantee)}`] : []),
    '',
    `👥 <b>${left} of ${offer.cap}</b> places left`,
    `⏰ Closes <b>${closes} UTC</b>`,
    '',
    '🔞 <i>Play responsibly</i>',
  ].join('\n');
  const kb = new InlineKeyboard();
  if (ctx.checkout.url) kb.url(ctx.checkout.text, ctx.checkout.url).row().text('✅ I’ve paid', `paid:${offer.id}`);
  else kb.text(ctx.checkout.text, ctx.checkout.data!);
  kb.row().text('Not now', `decline:${offer.id}`);
  return { text, keyboard: kb };
}

/** Price block: opportunity price, the usual price struck through and the discount. */
function priceLines(price: number, currency: string, reference?: number): string[] {
  const off = discountPct(reference, price);
  if (off === null || !reference) return [`💰 <b>${formatPrice(price, currency)}</b>`];
  return [`💰 Opportunity price: <b>${formatPrice(price, currency)}</b>  🔥 <b>-${off}%</b>`, `      Usual price: <s>${formatPrice(reference, currency)}</s>`];
}

const ICON: Record<Publication['status'], string> = { won: '✅', lost: '✖️', void: '🔵', open: '⏳' };

/**
 * Each line links to the bot with a deep link (t.me/<bot>?start=p<publicationId>).
 * Telegram has no links to single messages in a private bot chat, so tapping the
 * line makes the bot reply to the original pick post, which the user can jump to.
 */
export function summaryPost(window: SummaryRow[], stats: Stats, botUsername: string): string {
  return [
    '📊 <b>SUMMARY</b>',
    '',
    '• Our work speaks for itself, and the results prove it.',
    '',
    ...window.map(
      ({ publicationId, pick, status }) =>
        `${ICON[status]} <a href="https://t.me/${botUsername}?start=p${publicationId}">Stake ${pct(pick.stakePct)} Odds ${pick.odds.toFixed(2)}</a>`,
    ),
    '',
    `📊 <b>SUMMARY ${stats.wins}/${stats.total} ✅  HIT RATE ${stats.rate}% 📈</b>`,
  ].join('\n');
}

export function statsMessage(stats: Stats, last: Array<{ pick: Pick; status: Publication['status'] }>): string {
  if (stats.total + stats.draws === 0) return '📊 No results yet. Your first picks are on the way.';
  return [
    '📊 <b>Latest stats</b>',
    '',
    `Record: ${stats.wins}/${stats.total} ✅  (hit rate ${stats.rate}%)`,
    `Current run: ${stats.run} win${stats.run === 1 ? '' : 's'} in a row`,
    stats.draws ? `Draws: ${stats.draws} 🔵` : '',
    '',
    'Last results:',
    ...last.map(({ pick, status }) => `${ICON[status]} ${esc(pick.homeTeam)} vs ${esc(pick.awayTeam)} @${pick.odds.toFixed(2)}`),
    '',
    'Want every pick with full analysis? Go to Metrika 👇',
  ]
    .filter((l, i, arr) => !(l === '' && arr[i - 1] === ''))
    .join('\n');
}

/** Premium plans message: what it includes, each plan with its price per day, one pay button per plan. */
export function plansPost(view: PlansView): { text: string; keyboard: InlineKeyboard } {
  const kb = new InlineKeyboard();
  const date = (iso: string) => iso.slice(0, 16).replace('T', ' ');
  // Premium active: status only (no buy buttons, no checkout created).
  if (view.activeUntil) {
    const days = Math.max(0, (Date.parse(view.activeUntil) - Date.now()) / 86_400_000);
    const left = days < 1 ? '<b>less than a day</b>' : `<b>${Math.floor(days)} day${Math.floor(days) === 1 ? '' : 's'}</b>`;
    const r = view.renewing;
    const lines = r
      ? [
          '💎 <b>YOU ARE PREMIUM</b>',
          '',
          `🔁 <b>${r.plan.label}</b> · renews automatically`,
          `📅 Next renewal: <b>${date(r.nextCharge)} UTC</b> · <b>${formatPrice(r.plan.price, r.plan.currency)}</b>`,
          `⏳ ${left} left in this period`,
          ...(r.pastDue ? ['', '⚠️ <b>The last renewal payment failed.</b> Kunfupay will try again.'] : []),
          '',
          '<i>Cancel the renewal anytime: you keep Premium until the end of the period you paid.</i>',
        ]
      : ['💎 <b>YOU ARE PREMIUM</b>', '', `📅 Active until <b>${date(view.activeUntil)} UTC</b>`, `⏳ ${left} left`, '', 'It will not renew by itself.'];
    if (r) kb.text('🔕 Cancel auto-renewal', 'subcancel:ask');
    else kb.text('💎 Keep Premium', 'plans:buy');
    return { text: lines.join('\n'), keyboard: kb };
  }
  const head =
    view.reason === 'ended' ? ['⌛ <b>YOUR PREMIUM HAS ENDED</b>', '', 'Keep the full experience:'] : [`💎 <b>${PREMIUM.name}</b>`];
  const per = (days: number) => (days === 7 ? 'week' : days === 30 ? 'month' : `${days} days`);
  const text = [
    ...head,
    '',
    `✅ <b>5–10 picks</b> every day`,
    '✅ <b>1 STAKE 10</b> every day, included',
    '',
    ...view.plans.map(({ plan }) =>
      plan.recurring
        ? `🔁 <b>${plan.label}</b> · <b>${formatPrice(plan.price, plan.currency)}</b>/${per(plan.days)}  <i>(${formatPrice(perDay(plan), plan.currency)}/day)</i>`
        : `▪️ <b>${plan.label}</b> · <b>${formatPrice(plan.price, plan.currency)}</b>  <i>(one time)</i>`,
    ),
    '',
    '<i>Weekly and Monthly renew automatically. Cancel anytime with /subscription.</i>',
    '🔞 <i>Play responsibly</i>',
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

function formatKickoff(iso: string): string {
  const d = new Date(iso);
  return d.toUTCString().slice(0, 22) + ' UTC';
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
