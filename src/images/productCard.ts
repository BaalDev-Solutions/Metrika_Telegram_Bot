import { Resvg } from '@resvg/resvg-js';
import { formatPrice, type Product } from '../core/products.js';

/**
 * Product image for offers: an SVG template filled with the product's real data,
 * rendered to PNG. Numbers always come from the catalog, never from an image model.
 * 1200×675 (16:9) so Telegram shows it large.
 */

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function productCardSvg(product: Product): string {
  const W = 1200;
  const H = 675;
  const odds = `Odds ${product.minOdds.toFixed(2)}–${product.maxOdds.toFixed(2)}`;
  const price = formatPrice(product.price, product.currency);
  const font = 'Helvetica Neue, Helvetica, Arial, sans-serif';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <radialGradient id="glow" cx="50%" cy="42%" r="65%">
      <stop offset="0%" stop-color="#16351f"/>
      <stop offset="60%" stop-color="#0d1410"/>
      <stop offset="100%" stop-color="#070908"/>
    </radialGradient>
    <linearGradient id="gold" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#f6d27a"/>
      <stop offset="50%" stop-color="#d4a43a"/>
      <stop offset="100%" stop-color="#f6d27a"/>
    </linearGradient>
    <linearGradient id="green" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#34d399"/>
      <stop offset="100%" stop-color="#10b981"/>
    </linearGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#glow)"/>
  <rect x="24" y="24" width="${W - 48}" height="${H - 48}" rx="36" fill="none" stroke="url(#gold)" stroke-width="4"/>

  <!-- brand -->
  <g transform="translate(72 104)">
    <rect x="0" y="-40" width="52" height="52" rx="12" fill="url(#green)"/>
    <text x="26" y="-4" text-anchor="middle" font-family="${font}" font-size="30" font-weight="800" fill="#06110b">M</text>
    <text x="70" y="0" font-family="${font}" font-size="34" font-weight="800" fill="#ffffff" letter-spacing="2">METRIKA<tspan fill="#34d399" font-size="24" font-weight="700">TIPS</tspan></text>
  </g>
  <text x="${W - 72}" y="100" text-anchor="end" font-family="${font}" font-size="24" font-weight="700" fill="#f6d27a" letter-spacing="6">PREMIUM PICK</text>

  <!-- product name -->
  <text x="${W / 2}" y="352" text-anchor="middle" font-family="${font}" font-size="190" font-weight="900" fill="url(#gold)" letter-spacing="4">${esc(product.name)}</text>
  <text x="${W / 2}" y="420" text-anchor="middle" font-family="${font}" font-size="34" font-weight="500" fill="#d1d5db">Our highest-confidence single pick</text>

  <!-- chips -->
  <g font-family="${font}" font-size="34" font-weight="700">
    <rect x="${W / 2 - 292}" y="480" width="330" height="76" rx="38" fill="#111a14" stroke="#34d399" stroke-width="2"/>
    <text x="${W / 2 - 127}" y="530" text-anchor="middle" fill="#ffffff">${esc(odds)}</text>
    <rect x="${W / 2 + 62}" y="480" width="230" height="76" rx="38" fill="url(#green)"/>
    <text x="${W / 2 + 177}" y="530" text-anchor="middle" fill="#06110b">${esc(price)}</text>
  </g>
</svg>`;
}

const cache = new Map<string, Buffer>();

export function productCardPng(product: Product): Buffer {
  const key = `${product.id}:${product.name}:${product.price}:${product.minOdds}:${product.maxOdds}`;
  let png = cache.get(key);
  if (!png) {
    png = new Resvg(productCardSvg(product), { font: { loadSystemFonts: true } }).render().asPng();
    cache.set(key, png);
  }
  return png;
}
