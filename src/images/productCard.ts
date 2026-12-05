import { Resvg } from '@resvg/resvg-js';
import { discountPct, formatPrice, type Product } from '../core/products.js';
import { CANVAS, COLORS, FONT, TYPE, chips, esc, frame } from './brand.js';

/**
 * Product image for offers, built on the Metrika design system (brand.ts).
 * Numbers always come from the catalog, never from an image model.
 */
export function productCardSvg(product: Product, priceOverride?: number): string {
  const cx = CANVAS.width / 2;
  const odds = `Odds ${product.minOdds.toFixed(2)}–${product.maxOdds.toFixed(2)}`;
  const price = formatPrice(priceOverride ?? product.price, product.currency);
  const pct = discountPct(product, priceOverride ?? product.price);
  const accent = product.type === 'paid' ? 'gold' : 'green';
  return frame({
    accent,
    tag: product.type === 'paid' ? 'Premium pick' : 'Free pick',
    content: `
  <text x="${cx}" y="352" text-anchor="middle" font-family="${FONT}" font-size="${TYPE.hero}" font-weight="900" fill="url(#${accent})" letter-spacing="4">${esc(product.name)}</text>
  <text x="${cx}" y="420" text-anchor="middle" font-family="${FONT}" font-size="${TYPE.subtitle}" font-weight="500" fill="${COLORS.inkMuted}">Our highest-confidence single pick</text>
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

const cache = new Map<string, Buffer>();

export function renderPng(svg: string): Buffer {
  return new Resvg(svg, { font: { loadSystemFonts: true } }).render().asPng();
}

export function productCardPng(product: Product, price = product.price): Buffer {
  const key = `${product.id}:${product.name}:${price}:${product.minOdds}:${product.maxOdds}`;
  let png = cache.get(key);
  if (!png) {
    png = renderPng(productCardSvg(product, price));
    cache.set(key, png);
  }
  return png;
}
