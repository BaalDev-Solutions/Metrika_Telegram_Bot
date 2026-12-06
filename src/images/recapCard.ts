import { TYPE, fitSize, frame, hero, tiles, type Tile } from './brand.js';
import { renderPng } from './productCard.js';

export interface RecapCardData {
  wins: number;
  total: number;
  rate: number;
  /** Highest odds won in the period, if any. */
  bestOdds?: number;
  /** Longest run of wins in the period. */
  bestRun: number;
  lang?: 'en' | 'es';
}

/** Weekly recap banner (design system): the member's own week. Every number comes from their record. */
export function recapCardSvg(d: RecapCardData): string {
  const es = d.lang === 'es';
  const n = String(d.wins);
  const rest = es ? (d.wins === 1 ? ' VICTORIA' : ' VICTORIAS') : d.wins === 1 ? ' WIN' : ' WINS';
  const items: Tile[] = [
    { label: es ? 'Historial' : 'Record', value: `${d.wins}/${d.total}` },
    { label: es ? 'Acierto' : 'Hit rate', value: `${d.rate}%`, primary: true },
    ...(d.bestOdds ? [{ label: es ? 'Mejor cuota' : 'Best odds', value: `@${d.bestOdds.toFixed(2)}` }] : []),
    ...(d.bestRun >= 3 ? [{ label: es ? 'Mejor racha' : 'Best run', value: es ? `${d.bestRun} seguidas` : `${d.bestRun} in a row`, streak: true }] : []),
  ];
  return frame({
    accent: 'green',
    format: 'banner',
    tag: es ? 'Tu semana' : 'Your week',
    lang: d.lang,
    content: `
  ${hero([{ text: n, shade: 'green' }, { text: rest }], 226, fitSize(n + rest, TYPE.title + 30, 900), 'white')}
  ${tiles(items, 300, 'green', 100)}`,
  });
}

export function recapCardPng(d: RecapCardData): Buffer {
  return renderPng(recapCardSvg(d));
}
