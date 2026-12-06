/**
 * Winner tickets carry a stamp: a green, half-transparent "WIN" label, centred and tilted,
 * over Metrika's own ticket. The ticket stays readable underneath.
 */
import { Resvg } from '@resvg/resvg-js';
import { COLORS, FONT, FONT_DISPLAY, FONT_FILES } from './brand.js';

export function winStampPng(ticket: Buffer, lang: 'en' | 'es' = 'en'): Buffer {
  try {
    const href = `data:image/png;base64,${ticket.toString('base64')}`;
    const { width: W, height: H } = new Resvg(`<svg xmlns="http://www.w3.org/2000/svg"><image href="${href}"/></svg>`);
    if (!W || !H) return ticket;
    const word = lang === 'es' ? 'GANADA' : 'WIN';
    const size = Math.round(H * 0.17);
    const tw = word.length * size * 0.74; // Archivo Black capitals
    const check = size * 0.8;
    const pad = size * 0.3;
    const bw = tw + check + pad * 3;
    const bh = size * 1.3;
    const cx = bw / 2 - pad - check; // where the tick starts, from the label's centre
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
      <defs>
        <linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#5BFFB4"/><stop offset="55%" stop-color="${COLORS.green}"/><stop offset="100%" stop-color="#008F55"/></linearGradient>
        <filter id="glow" x="-30%" y="-60%" width="160%" height="220%"><feGaussianBlur stdDeviation="${size * 0.14}"/></filter>
      </defs>
      <image href="${href}" width="${W}" height="${H}"/>
      <g transform="translate(${W / 2}, ${H / 2}) rotate(-10)" opacity="0.6">
        <rect x="${-bw / 2}" y="${-bh / 2}" width="${bw}" height="${bh}" rx="${bh * 0.2}" fill="${COLORS.green}" opacity="0.7" filter="url(#glow)"/>
        <rect x="${-bw / 2}" y="${-bh / 2}" width="${bw}" height="${bh}" rx="${bh * 0.2}" fill="url(#g)" stroke="#FFFFFF" stroke-opacity="0.85" stroke-width="${size * 0.04}"/>
        <text x="${-bw / 2 + pad + size * 0.05}" y="${size * 0.36 + size * 0.06}" font-family="${FONT_DISPLAY}" font-size="${size}" fill="#003D24">${word}</text>
        <text x="${-bw / 2 + pad}" y="${size * 0.36}" font-family="${FONT_DISPLAY}" font-size="${size}" fill="#FFFFFF">${word}</text>
        <path d="M ${cx} ${size * 0.02} l ${check * 0.3} ${check * 0.3} l ${check * 0.55} ${-check * 0.68}" fill="none" stroke="#FFFFFF" stroke-width="${size * 0.15}" stroke-linecap="round" stroke-linejoin="round"/>
      </g>
    </svg>`;
    return new Resvg(svg, { font: { loadSystemFonts: false, fontFiles: FONT_FILES, defaultFontFamily: FONT } }).render().asPng();
  } catch {
    return ticket;
  }
}
