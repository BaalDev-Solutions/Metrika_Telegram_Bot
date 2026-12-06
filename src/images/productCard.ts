import { Resvg } from '@resvg/resvg-js';
import { discountPct, formatPrice, type Product } from '../core/products.js';
import { CANVAS, COLORS, FONT, FONT_FILES, TYPE, chips, esc, frame } from './brand.js';

/**
 * Product image for offers, built on the Metrika design system (brand.ts).
 * Numbers always come from the catalog, never from an image model.
 */
export function productCardSvg(product: Product, priceOverride?: number, reference?: number): string {
  const cx = CANVAS.width / 2;
  const odds = `Odds ${product.minOdds.toFixed(2)}–${product.maxOdds.toFixed(2)}`;
  const price = formatPrice(priceOverride ?? product.price, product.currency);
  const pct = discountPct(reference, priceOverride ?? product.price);
  const heroSize = heroFontSize(product.name);
  const accent = product.type === 'paid' ? 'gold' : 'green';
  return frame({
    accent,
    tag: product.type === 'paid' ? 'Premium pick' : 'Free pick',
    content: `
  <text x="${cx}" y="352" text-anchor="middle" font-family="${FONT}" font-size="${heroSize}" font-weight="900" fill="url(#${accent})" letter-spacing="4">${esc(product.name)}</text>
  <text x="${cx}" y="420" text-anchor="middle" font-family="${FONT}" font-size="${TYPE.subtitle}" font-weight="500" fill="${COLORS.inkMuted}">${esc(product.tagline)}</text>
  ${chips(
    [
      { text: odds, width: 330 },
      ...(pct !== null ? [{ text: `-${pct}%`, width: 150 }] : []),
      { text: price, width: 230, primary: true },
    ],
    480,
  )}`,
  });
}

/** Largest hero size (≤ TYPE.hero) that keeps the name inside the 1040 px content width. */
export function heroFontSize(name: string): number {
  const perChar = 0.74; // bold caps + letter-spacing, in em
  return Math.min(TYPE.hero, Math.floor(1040 / (name.length * perChar)));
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
  const cx = CANVAS.width / 2;
  const svg = frame({
    accent: 'gold',
    tag: 'Premium combo',
    content: `
  <text x="${cx}" y="330" text-anchor="middle" font-family="${FONT}" font-size="${heroFontSize(product.name)}" font-weight="900" fill="url(#gold)" letter-spacing="4">${esc(product.name)}</text>
  <text x="${cx}" y="400" text-anchor="middle" font-family="${FONT}" font-size="${TYPE.subtitle}" font-weight="500" fill="${COLORS.inkMuted}">${combo.legs?.length ?? 0} selections · combo + stake 10 singles</text>
  ${chips([{ text: `@${combo.odds.toFixed(2)}`, width: 260, primary: true }], 470)}`,
  });
  return renderPng(svg);
}

/** Premium plans card: what it includes and the three prices. */
export function premiumCardPng(name: string, tagline: string, plans: Array<{ label: string; price: string; best?: boolean }>): Buffer {
  const cx = CANVAS.width / 2;
  const svg = frame({
    accent: 'gold',
    tag: 'Subscription',
    content: `
  <text x="${cx}" y="300" text-anchor="middle" font-family="${FONT}" font-size="${heroFontSize('PREMIUM')}" font-weight="900" fill="url(#gold)" letter-spacing="4">PREMIUM</text>
  <text x="${cx}" y="364" text-anchor="middle" font-family="${FONT}" font-size="${TYPE.subtitle}" font-weight="700" fill="${COLORS.ink}">${esc(name.replace(/^PREMIUM\s*/i, ''))}</text>
  <text x="${cx}" y="416" text-anchor="middle" font-family="${FONT}" font-size="${TYPE.subtitle}" font-weight="500" fill="${COLORS.inkMuted}">${esc(tagline)}</text>
  ${chips(plans.map((p) => ({ text: `${p.label} ${p.price}`, width: 300, primary: p.best })), 480)}`,
  });
  return renderPng(svg);
}
