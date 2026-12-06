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
/** Product taglines in Spanish (the catalogue is written in English). */
export const TAGLINE_ES: Record<string, string> = {
  stake10: 'Nuestro pick simple de máxima confianza',
  superodds: 'Cuota alta, riesgo bajo: combinada + simples de stake alto',
  megacuota: 'Cuota enorme: combinada + simples de stake alto',
  recovery: 'Tu garantía',
  daily10: 'Tu STAKE 10 diario, incluido en Premium',
  gift: 'Gracias por invitar a tus amigos',
};

export function productCardSvg(product: Product, priceOverride?: number, reference?: number, lang: 'en' | 'es' = 'en'): string {
  const es = lang === 'es';
  const price = priceOverride ?? product.price;
  const pct = discountPct(reference, price);
  const paid = product.type === 'paid';
  const accent = paid ? 'gold' : 'green';
  const items: Tile[] = [
    { label: es ? 'Cuota' : 'Odds', value: `${product.minOdds.toFixed(2)}–${product.maxOdds.toFixed(2)}` },
    ...(pct !== null && reference ? [{ label: `${es ? 'Habitual' : 'Usual'} · -${pct}%`, value: formatPrice(reference, product.currency), strike: true }] : []),
    { label: es ? 'Hoy' : 'Today', value: formatPrice(price, product.currency), primary: true },
  ];
  return frame({
    accent,
    tag: paid ? (es ? 'Pick premium' : 'Premium pick') : es ? 'Pick gratis' : 'Free pick',
    lang,
    content: `
  ${hero(accentLastWord(product.name, accent), 330, heroFontSize(product.name), 'white')}
  ${subtitle((es && TAGLINE_ES[product.id]) || product.tagline, 392)}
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

export function productCardPng(product: Product, price = product.price, reference?: number, lang: 'en' | 'es' = 'en'): Buffer {
  const key = `${lang}:${product.id}:${product.name}:${price}:${reference}:${product.minOdds}:${product.maxOdds}`;
  let png = cache.get(key);
  if (!png) {
    png = renderPng(productCardSvg(product, price, reference, lang));
    cache.set(key, png);
  }
  return png;
}

/** Premium plans card: what it includes and the three prices. */
export function premiumCardPng(name: string, tagline: string, plans: Array<{ label: string; price: string; best?: boolean }>, lang: 'en' | 'es' = 'en'): Buffer {
  const rest = name.replace(/^PREMIUM\s*/i, '');
  const svg = frame({
    accent: 'gold',
    tag: lang === 'es' ? 'Suscripción' : 'Subscription',
    lang,
    content: `
  ${hero([{ text: 'PREMIUM', shade: 'gold' }], 300, fitSize('PREMIUM', TYPE.hero), 'gold')}
  ${subtitle(rest.toUpperCase(), 352, '#FFFFFF', 600)}
  ${subtitle(tagline, 396)}
  ${tiles(plans.map((p) => ({ label: p.label, value: p.price, primary: p.best })), 440, 'gold')}`,
  });
  return renderPng(svg);
}
