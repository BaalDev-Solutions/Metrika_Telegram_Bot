import { InlineKeyboard } from 'grammy';
import type { Pick, Resolution } from '../engine/types.js';
import type { Stats } from '../core/stats.js';
import type { Publication } from '../db/repo.js';
import type { SummaryRow } from '../core/publisher.js';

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

export function metrikaButton(url: string): InlineKeyboard {
  return new InlineKeyboard().url('🏆 Become a winner with Metrika Super IA', url);
}

export function pickKeyboard(pick: Pick, metrikaUrl: string, simulation: boolean): InlineKeyboard {
  const kb = new InlineKeyboard()
    .url(`🎯 Place your bet at ${pick.operator.name}`, pick.operator.affiliateUrl)
    .row()
    .url('🏆 Become a winner with Metrika Super IA', metrikaUrl);
  if (simulation) kb.row().text('✖️ Loss', `sim:${pick.id}:lost`).text('✅ Win', `sim:${pick.id}:won`);
  return kb;
}

export function pickPost(pick: Pick, metrikaUrl: string, simulation = false): { text: string; keyboard: InlineKeyboard } {
  const op = pick.operator;
  const lines = [
    `🚨 <b>Stake ${pct(pick.stakePct)} | Odds ${pick.odds.toFixed(2)}</b>`,
    `📚 <b>Confidence ${pick.confidence}%</b>`,
    '',
    `👉 ${esc(pick.homeTeam)} vs ${esc(pick.awayTeam)} — ${esc(pick.market)}: ${esc(pick.selection)}`,
    `<i>${esc(pick.league)} · ${formatKickoff(pick.kickoffAt)}</i>`,
    '',
    `<b>Analysis:</b> ${esc(truncate(pick.analysis, 600))}`,
    '',
    `🤑 Place your bet here: <a href="${esc(op.affiliateUrl)}">${esc(op.name)}</a>`,
  ];
  if (op.shortUrl) lines.push(esc(op.shortUrl));
  return { text: lines.join('\n'), keyboard: pickKeyboard(pick, metrikaUrl, simulation) };
}

export function resultReply(
  pick: Pick,
  status: Resolution['status'],
  stats: Stats,
  metrikaUrl: string,
): { lead?: string; text: string; keyboard?: InlineKeyboard } {
  if (status === 'lost') return { text: '✖️ LOST' };
  if (status === 'void') return { text: '🔵 DRAW' };
  return {
    // A lone emoji is shown large by Telegram: it goes first, as the reply to the pick.
    lead: '✅',
    text: [
      `✅ <b>WINNER — STAKE ${pct(pick.stakePct)} ODDS ${pick.odds.toFixed(2)}</b>`,
      '',
      `📊 Streak ${stats.wins}/${stats.total} ✅`,
    ].join('\n'),
    keyboard: metrikaButton(metrikaUrl),
  };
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

export const SUBSCRIPTION_TEXT = '💎 The service is free for the moment. Enjoy the picks!';

function truncate(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

function formatKickoff(iso: string): string {
  const d = new Date(iso);
  return d.toUTCString().slice(0, 22) + ' UTC';
}
