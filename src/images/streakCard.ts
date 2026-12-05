import { CANVAS, COLORS, FONT, TYPE, chips, frame } from './brand.js';
import { renderPng } from './productCard.js';

export interface StreakCardData {
  /** Consecutive wins right now. */
  run: number;
  /** Latest results, oldest first (max 10 shown). */
  results: Array<'won' | 'lost' | 'void'>;
  wins: number;
  total: number;
  rate: number;
}

/** One result marker: filled circle with a tick (win), cross (loss) or dash (draw). */
function marker(cx: number, cy: number, r: number, status: StreakCardData['results'][number]): string {
  const fill = status === 'won' ? COLORS.win : status === 'lost' ? COLORS.loss : COLORS.draw;
  const s = r * 0.42;
  const stroke = `stroke="${COLORS.inkOnGreen}" stroke-width="${r * 0.2}" stroke-linecap="round" stroke-linejoin="round" fill="none"`;
  const glyph =
    status === 'won'
      ? `<path d="M${cx - s} ${cy + 1}L${cx - s * 0.25} ${cy + s * 0.75}L${cx + s} ${cy - s * 0.7}" ${stroke}/>`
      : status === 'lost'
        ? `<path d="M${cx - s * 0.75} ${cy - s * 0.75}L${cx + s * 0.75} ${cy + s * 0.75}M${cx + s * 0.75} ${cy - s * 0.75}L${cx - s * 0.75} ${cy + s * 0.75}" ${stroke}/>`
        : `<path d="M${cx - s * 0.8} ${cy}H${cx + s * 0.8}" ${stroke}/>`;
  return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}"/>${glyph}`;
}

/** Streak image built on the design system (brand.ts). Every number comes from the record. */
export function streakCardSvg(d: StreakCardData): string {
  const cx = CANVAS.width / 2;
  const shown = d.results.slice(-10);
  const r = 30;
  const gap = 20;
  const rowWidth = shown.length * 2 * r + (shown.length - 1) * gap;
  const startX = cx - rowWidth / 2 + r;
  const markers = shown.map((s, i) => marker(startX + i * (2 * r + gap), 300, r, s)).join('');
  const headline = d.run === 1 ? '1 WIN IN A ROW' : `${d.run} WINS IN A ROW`;

  return frame({
    accent: 'green',
    format: 'banner',
    tag: 'Winning streak',
    content: `
  <text x="${cx}" y="222" text-anchor="middle" font-family="${FONT}" font-size="${TYPE.title}" font-weight="900" fill="url(#green)" letter-spacing="2">${headline}</text>
  ${markers}
  ${chips(
    [
      { text: `Record ${d.wins}/${d.total}`, width: 300 },
      { text: `${d.rate}% hit rate`, width: 280, primary: true },
    ],
    370,
  )}`,
  });
}

export function streakCardPng(d: StreakCardData): Buffer {
  return renderPng(streakCardSvg(d));
}
