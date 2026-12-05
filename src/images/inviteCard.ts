import { CANVAS, COLORS, FONT, TYPE, chips, frame } from './brand.js';
import { renderPng } from './productCard.js';

export interface InviteCardData {
  /** Friends needed for one gift. */
  perGift: number;
  /** Friends who joined with this user's link. */
  joined: number;
  /** Gifts already earned. */
  gifts: number;
}

/** Invite banner (design system): the promise, a progress bar towards the next gift, real counts. */
export function inviteCardSvg(d: InviteCardData): string {
  const cx = CANVAS.width / 2;
  const progress = d.joined % d.perGift;
  const r = 30;
  const gap = 28;
  const giftW = 64;
  const rowWidth = d.perGift * 2 * r + d.perGift * gap + giftW; // dots + gift at the end
  const startX = cx - rowWidth / 2 + r;
  const dots = Array.from({ length: d.perGift }, (_, i) => {
    const x = startX + i * (2 * r + gap);
    const done = i < progress;
    return done
      ? `<circle cx="${x}" cy="300" r="${r}" fill="${COLORS.green}"/><path d="M${x - 12} ${300 + 1}L${x - 3} ${300 + 10}L${x + 13} ${300 - 9}" stroke="${COLORS.inkOnGreen}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`
      : `<circle cx="${x}" cy="300" r="${r}" fill="none" stroke="${COLORS.green}" stroke-width="3" stroke-dasharray="6 6"/>`;
  }).join('');
  // Gift box drawn with shapes (emoji fonts are not available to the renderer).
  const gx = startX + d.perGift * (2 * r + gap) - r;
  const gift = `<g fill="url(#gold)">
    <rect x="${gx}" y="${300 - 6}" width="${giftW}" height="38" rx="4"/>
    <rect x="${gx - 4}" y="${300 - 22}" width="${giftW + 8}" height="18" rx="4"/>
    <path d="M${gx + giftW / 2} ${300 - 22}c-10 -18 -30 -14 -24 -2c4 6 18 4 24 2zM${gx + giftW / 2} ${300 - 22}c10 -18 30 -14 24 -2c-4 6 -18 4 -24 2z"/>
  </g>
  <rect x="${gx + giftW / 2 - 5}" y="${300 - 22}" width="10" height="54" fill="${COLORS.bgMid}"/>`;
  return frame({
    accent: 'gold',
    format: 'banner',
    tag: 'Invite & win',
    content: `
  <text x="${cx}" y="196" text-anchor="middle" font-family="${FONT}" font-size="64" font-weight="900" fill="${COLORS.ink}" letter-spacing="2">INVITE ${d.perGift} FRIENDS</text>
  <text x="${cx}" y="246" text-anchor="middle" font-family="${FONT}" font-size="40" font-weight="900" fill="url(#gold)" letter-spacing="2">= 1 FREE STAKE 10</text>
  ${dots}
  ${gift}
  ${chips(
    [
      { text: `${progress}/${d.perGift} joined`, width: 260 },
      { text: `${d.gifts} free pick${d.gifts === 1 ? '' : 's'} won`, width: 300, primary: true },
    ],
    370,
  )}`,
  });
}

export function inviteCardPng(d: InviteCardData): Buffer {
  return renderPng(inviteCardSvg(d));
}

void TYPE;
