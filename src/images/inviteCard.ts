import { CANVAS, COLORS, FONT_DISPLAY, TYPE, fitSize, frame, hero, tiles } from './brand.js';
import { renderPng } from './productCard.js';

export interface InviteCardData {
  /** Friends needed for one gift. */
  perGift: number;
  /** Friends who joined with this user's link. */
  joined: number;
  /** Gifts already earned. */
  gifts: number;
  lang?: 'en' | 'es';
}

/** Invite banner (design system): the promise, a progress bar towards the next gift, real counts. */
export function inviteCardSvg(d: InviteCardData): string {
  const progress = d.joined % d.perGift;
  const r = 24;
  const gap = 14;
  const startX = CANVAS.margin + r;
  const cy = 278;
  const dots = Array.from({ length: d.perGift }, (_, i) => {
    const x = startX + i * (2 * r + gap);
    return i < progress
      ? `<circle cx="${x}" cy="${cy}" r="${r}" fill="url(#shadeGreen)"/><path d="M${x - 10} ${cy + 1}L${x - 3} ${cy + 8}L${x + 11} ${cy - 8}" stroke="${COLORS.inkOnGreen}" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`
      : `<circle cx="${x}" cy="${cy}" r="${r}" fill="#141816" stroke="${COLORS.green}" stroke-width="3" stroke-dasharray="6 6"/>`;
  }).join('');
  // Gift box drawn with shapes (emoji fonts are not available to the renderer).
  const giftW = 56;
  const gx = startX + d.perGift * (2 * r + gap) - r + 6;
  const gift = `<g fill="url(#shadeGold)">
    <rect x="${gx}" y="${cy - 6}" width="${giftW}" height="34" rx="4"/>
    <rect x="${gx - 4}" y="${cy - 22}" width="${giftW + 8}" height="18" rx="4"/>
    <path d="M${gx + giftW / 2} ${cy - 22}c-9 -16 -27 -12 -21 -2c4 5 16 4 21 2zM${gx + giftW / 2} ${cy - 22}c9 -16 27 -12 21 -2c-4 5 -16 4 -21 2z"/>
  </g>
  <rect x="${gx + giftW / 2 - 5}" y="${cy - 22}" width="10" height="50" fill="#050706"/>`;
  const es = d.lang === 'es';
  const line = es ? `INVITA A ${d.perGift} AMIGOS` : `INVITE ${d.perGift} FRIENDS`;
  return frame({
    accent: 'gold',
    format: 'banner',
    tag: es ? 'Invita y gana' : 'Invite & win',
    lang: d.lang,
    content: `
  ${hero([{ text: es ? 'INVITA A ' : 'INVITE ' }, { text: String(d.perGift), shade: 'gold' }, { text: es ? ' AMIGOS' : ' FRIENDS' }], 180, fitSize(line + ' ', TYPE.title, 860), 'white')}
  <text x="${CANVAS.margin + 2}" y="220" font-family="${FONT_DISPLAY}" font-weight="900" font-size="26" fill="url(#shadeGold)" filter="url(#shade)">${es ? '= 1 STAKE 10 GRATIS' : '= 1 FREE STAKE 10'}</text>
  <g filter="url(#softShade)">${dots}${gift}</g>
  ${tiles(
    [
      { label: es ? 'Han entrado' : 'Joined', value: `${progress}/${d.perGift}` },
      { label: es ? 'Picks gratis ganados' : 'Free picks won', value: String(d.gifts), primary: true },
    ],
    316,
    'gold',
    92,
  )}`,
  });
}

export function inviteCardPng(d: InviteCardData): Buffer {
  return renderPng(inviteCardSvg(d));
}


