import { discountPct, formatPrice, type Product } from '../core/products.js';
import { CANVAS, COLORS, FONT, fitSize, frame, hero, tiles, type Accent, type Shade, type Tile } from './brand.js';
import { renderPng } from './productCard.js';

/**
 * SUPERODDS images (SAFE SUPERODDS, MEGACUOTA): the odds are the hero.
 * Design agent rules (DESIGN.md): 1) the odds are the biggest thing on the image;
 * 2) a good win streak (3 in a row or more) is shown, filled green; otherwise it is left out.
 */
export interface SuperoddsCardData {
  /** Combined odds of the combo; the product's range is shown when unknown. */
  odds?: number;
  legs?: number;
  /** Offer only: price shown to this user and the usual price (a price really charged). */
  price?: number;
  reference?: number;
  /** The user's own record: shown when the current run is 3 or more. */
  record?: { wins: number; total: number; run: number };
  lang?: 'en' | 'es';
}

/** Each SUPERODDS product has its own accent so the two never look alike. */
export const SUPERODDS_ACCENT: Record<string, Accent> = { superodds: 'gold', megacuota: 'fire' };

export const MIN_STREAK_SHOWN = 3;

export function superoddsCardSvg(product: Product, d: SuperoddsCardData, tag: string): string {
  const accent = SUPERODDS_ACCENT[product.id] ?? 'gold';
  const shade = accent as Shade;
  const M = CANVAS.margin;
  const name = product.name;
  const i = name.lastIndexOf(' ');
  const nameParts = i < 0 ? [{ text: name, shade }] : [{ text: name.slice(0, i + 1) }, { text: name.slice(i + 1), shade }];
  const odds = d.odds ? `@${d.odds.toFixed(2)}` : `${product.minOdds.toFixed(2)}–${product.maxOdds.toFixed(2)}`;
  const es = d.lang === 'es';
  const oddsLabel = d.odds ? (es ? 'CUOTA COMBINADA' : 'COMBINED ODDS') : es ? 'CUOTA' : 'ODDS';
  const oddsSize = fitSize(odds, 220, 1000);

  const items: Tile[] = [];
  if (d.record && d.record.run >= MIN_STREAK_SHOWN) {
    items.push({ label: es ? `Racha · ${d.record.run} seguidas` : `Streak · ${d.record.run} in a row`, value: `${d.record.wins}/${d.record.total}`, streak: true });
  }
  if (d.legs) items.push({ label: es ? 'Selecciones' : 'Selections', value: String(d.legs) });
  if (d.price !== undefined) {
    const pct = discountPct(d.reference, d.price);
    if (pct !== null && d.reference) items.push({ label: `${es ? 'Habitual' : 'Usual'} · -${pct}%`, value: formatPrice(d.reference, product.currency), strike: true });
    items.push({ label: es ? 'Hoy' : 'Today', value: formatPrice(d.price, product.currency), primary: true });
  }

  return frame({
    accent,
    tag,
    lang: d.lang,
    content: `
  ${hero(nameParts, 184, fitSize(name, 60, 900), 'white')}
  <text x="${M}" y="236" font-family="${FONT}" font-size="20" font-weight="600" letter-spacing="5" fill="${COLORS.inkMuted}">${oddsLabel}</text>
  ${hero([{ text: odds, shade }], 236 + oddsSize * 0.8, oddsSize, shade)}
  ${tiles(items, 466, accent, 100)}`,
  });
}

export function superoddsCardPng(product: Product, d: SuperoddsCardData, tag = 'Premium combo'): Buffer {
  return renderPng(superoddsCardSvg(product, d, tag));
}
