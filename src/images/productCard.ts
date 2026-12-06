import { Resvg } from '@resvg/resvg-js';
import { discountPct, formatPrice, type Product } from '../core/products.js';
import { FONT, FONT_FILES, TYPE, fitSize, frame, hero, subtitle, tiles, type Shade, type Tile } from './brand.js';

/** Headline parts: the last word takes the accent shade ("STAKE " white + "10" gold). */
function accentLastWord(text: string, accent: Shade): Array<{ text: string; shade?: Shade }> {
  const i = text.lastIndexOf(' ');
  return i < 0 ? [{ text, shade: accent }] : [{ text: text.slice(0, i + 1) }, { text: text.slice(i + 1), shade: accent }];
}

/**
 * Product image for offers, built on the Metrika design system (brand.ts).
 * Numbers always come from the catalog, never from an image model.
 */
export function productCardSvg(product: Product, priceOverride?: number, reference?: number): string {
  const price = priceOverride ?? product.price;
  const pct = discountPct(reference, price);
  const paid = product.type === 'paid';
  const accent = paid ? 'gold' : 'green';
  const items: Tile[] = [
    { label: 'Odds', value: `${product.minOdds.toFixed(2)}–${product.maxOdds.toFixed(2)}` },
    ...(pct !== null && reference ? [{ label: `Usual · -${pct}%`, value: formatPrice(reference, product.currency), strike: true }] : []),
    { label: 'Today', value: formatPrice(price, product.currency), primary: true },
  ];
  return frame({
    accent,
    tag: paid ? 'Premium pick' : 'Free pick',
    content: `
  ${hero(accentLastWord(product.name, accent), 330, heroFontSize(product.name), 'white')}
  ${subtitle(product.tagline, 392)}
  ${tiles(items, 440, accent)}`,
  });
}

/** Largest hero size (≤ TYPE.hero) that keeps the name inside the content width. */
export function heroFontSize(name: string): number {
  return fitSize(name, TYPE.hero);
}

const cache = new Map<string, Buffer>();

export function renderPng(svg: string): Buffer {
  return new Resvg(svg, { font: { loadSystemFonts: false, fontFiles: FONT_FILES, defaultFontFamily: FONT } }).render().asPng();
}

export function productCardPng(product: Product, price = product.price, reference?: number): Buffer {
  const key = `${product.id}:${product.name}:${price}:${reference}:${product.minOdds}:${product.maxOdds}`;
  let png = cache.get(key);
  if (!png) {
    png = renderPng(productCardSvg(product, price, reference));
    cache.set(key, png);
  }
  return png;
}

/** Card for a delivered combo: product name, combined odds and number of selections. */
export function comboCardPng(product: Product, combo: { odds: number; legs?: unknown[] }): Buffer {
  const svg = frame({
    accent: 'gold',
    tag: 'Premium combo',
    content: `
  ${hero(accentLastWord(product.name, 'gold'), 330, heroFontSize(product.name), 'white')}
  ${subtitle('Combo + stake 10 singles', 392)}
  ${tiles(
    [
      { label: 'Selections', value: String(combo.legs?.length ?? 0) },
      { label: 'Combined odds', value: `@${combo.odds.toFixed(2)}`, primary: true },
    ],
    440,
    'gold',
  )}`,
  });
  return renderPng(svg);
}

/** Premium plans card: what it includes and the three prices. */
export function premiumCardPng(name: string, tagline: string, plans: Array<{ label: string; price: string; best?: boolean }>): Buffer {
  const rest = name.replace(/^PREMIUM\s*/i, '');
  const svg = frame({
    accent: 'gold',
    tag: 'Subscription',
    content: `
  ${hero([{ text: 'PREMIUM', shade: 'gold' }], 300, fitSize('PREMIUM', TYPE.hero), 'gold')}
  ${subtitle(rest.toUpperCase(), 352, '#FFFFFF', 600)}
  ${subtitle(tagline, 396)}
  ${tiles(plans.map((p) => ({ label: p.label, value: p.price, primary: p.best })), 440, 'gold')}`,
  });
  return renderPng(svg);
}
