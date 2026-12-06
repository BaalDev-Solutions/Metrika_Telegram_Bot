import { CANVAS, COLORS, TYPE, fitSize, frame, hero, tiles } from './brand.js';
import { renderPng } from './productCard.js';

export interface StreakCardData {
  /** Consecutive wins right now. */
  run: number;
  /** Latest results, oldest first (max 10 shown). */
  results: Array<'won' | 'lost' | 'void'>;
  wins: number;
  total: number;
  rate: number;
  lang?: 'en' | 'es';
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
  const shown = d.results.slice(-10);
  const r = 26;
  const gap = 14;
  const startX = CANVAS.margin + r;
  const markers = shown.map((s, i) => marker(startX + i * (2 * r + gap), 268, r, s)).join('');
  const n = String(d.run);
  const es = d.lang === 'es';
  const rest = es ? (d.run === 1 ? ' VICTORIA' : ' VICTORIAS SEGUIDAS') : d.run === 1 ? ' WIN IN A ROW' : ' WINS IN A ROW';
  return frame({
    accent: 'green',
    format: 'banner',
    tag: es ? 'Racha ganadora' : 'Winning streak',
    lang: d.lang,
    content: `
  ${hero([{ text: n, shade: 'green' }, { text: rest }], 206, fitSize(n + rest, TYPE.title), 'white')}
  <g filter="url(#softShade)">${markers}</g>
  ${tiles(
    [
      { label: es ? 'Historial' : 'Record', value: `${d.wins}/${d.total}` },
      { label: es ? 'Acierto' : 'Hit rate', value: `${d.rate}%`, primary: true },
    ],
    316,
    'green',
    92,
  )}`,
  });
}

export function streakCardPng(d: StreakCardData): Buffer {
  return renderPng(streakCardSvg(d));
}
