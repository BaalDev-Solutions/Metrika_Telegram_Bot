/**
 * A pick sent as STAKE 10 keeps Metrika's own card, with one change: the two chips at the
 * bottom-left (fair probability, and Metrika's own stake, e.g. "STAKE 1.7%") are replaced by
 * a single gold "STAKE 10" chip, so image and text say the same. A gold border around the
 * card tells it apart from the free picks at a glance. The chip is found by reading the card's pixels, because its position
 * moves with the language and the numbers. If it can't be found, the card is returned untouched.
 */
import { Resvg } from '@resvg/resvg-js';
import { COLORS, FONT, FONT_DISPLAY, FONT_FILES } from './brand.js';

const ROW = 548; // a row that crosses the chips above their text
const TOP = 540;
const BOTTOM = 592;

export function stake10CardPng(card: Buffer): Buffer {
  try {
    const href = `data:image/png;base64,${card.toString('base64')}`;
    const base = new Resvg(`<svg xmlns="http://www.w3.org/2000/svg"><image href="${href}"/></svg>`).render();
    const { width: W, height: H, pixels } = base;
    if (W !== 1200 || H !== 630) return card; // not the layout this was measured on
    const lum = (x: number, y: number) => pixels[(y * W + x) * 4]! + pixels[(y * W + x) * 4 + 1]! + pixels[(y * W + x) * 4 + 2]!;
    const bg = lum(600, ROW);
    // Chips are slightly lighter than the background: collect the runs of lighter pixels on the row.
    const chips: Array<[number, number]> = [];
    let start = -1;
    for (let x = 30; x < 700; x++) {
      const inside = lum(x, ROW) > bg + 12;
      if (inside && start < 0) start = x;
      if (!inside && start >= 0) {
        if (x - start > 60) chips.push([start, x - 1]);
        start = -1;
      }
    }
    // First chip: fair probability · second: Metrika's own stake. Both go: a STAKE 10 card shows only "STAKE 10".
    const [first, stake] = chips;
    if (chips.length !== 2 || !first || !stake || stake[0] > 420 || stake[1] - stake[0] > 280) return card;
    const x0 = first[0];
    const b = (x: number, y: number) => `rgb(${pixels[(y * W + x) * 4]},${pixels[(y * W + x) * 4 + 1]},${pixels[(y * W + x) * 4 + 2]})`;
    // The chip is the card's headline: as tall as the space under the pick box allows.
    const w = 372;
    const bh = 88;
    const by = 514;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
      <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#FFF1A8"/><stop offset="50%" stop-color="${COLORS.gold}"/><stop offset="100%" stop-color="#D97706"/></linearGradient></defs>
      <image href="${href}" width="${W}" height="${H}"/>
      <rect x="${x0 - 3}" y="${TOP - 4}" width="${stake[1] - x0 + 8}" height="${BOTTOM - TOP + 8}" fill="${b(600, ROW)}"/>
      <rect x="${x0 + 5}" y="${by + 6}" width="${w}" height="${bh}" rx="18" fill="#000000"/>
      <rect x="${x0}" y="${by}" width="${w}" height="${bh}" rx="18" fill="url(#g)"/>
      <text x="${x0 + w / 2}" y="${by + bh / 2 + 20}" text-anchor="middle" font-family="${FONT_DISPLAY}" font-size="56" letter-spacing="1" fill="${COLORS.inkOnGreen}">STAKE 10</text>
      <rect x="4" y="4" width="${W - 8}" height="${H - 8}" rx="14" fill="none" stroke="url(#g)" stroke-width="8"/>
      <rect x="11" y="11" width="${W - 22}" height="${H - 22}" rx="9" fill="none" stroke="${COLORS.gold}" stroke-opacity="0.28" stroke-width="2"/>
    </svg>`;
    return new Resvg(svg, { font: { loadSystemFonts: false, fontFiles: FONT_FILES, defaultFontFamily: FONT } }).render().asPng();
  } catch {
    return card;
  }
}
