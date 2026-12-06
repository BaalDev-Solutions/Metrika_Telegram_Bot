/**
 * Metrika design system for generated images. Every template builds on these tokens,
 * on `frame()` and on `tiles()`, so all images share canvas, header, type and footer.
 * The design agent may only choose among the options exposed here (see DESIGN.md).
 * Logo, colours and font are Metrika's own (assets/brand, Metrika app tokens).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const asset = (path: string) => fileURLToPath(new URL(`../../assets/${path}`, import.meta.url));

/** Official METRIKA TIPS lockup for dark backgrounds (white METRIKA, green TIPS), 1266 × 192. */
const LOGO = { href: `data:image/png;base64,${readFileSync(asset('brand/metrika-tips-logo.png')).toString('base64')}`, ratio: 1266 / 192 };

/** The isotype's white mark ("///."), 298 × 298 units, from Metrika's icon.svg. Used as a faint watermark. */
const MARK_PATH = 'M2468 2220 c-272 -6 -247 7 -347 -186 -38 -73 -121 -224 -184 -336 -165 -291 -507 -918 -507 -930 0 -5 91 -8 234 -6 279 4 258 -6 343 163 31 61 113 211 183 335 70 124 146 261 170 305 23 44 112 207 198 363 85 156 151 286 146 290 -5 4 -111 5 -236 2z M1496 2018 c-7 -13 -92 -167 -189 -343 -96 -176 -240 -439 -319 -585 -80 -146 -153 -280 -162 -297 l-17 -33 218 0 218 0 340 622 c187 342 341 630 343 640 3 17 -10 18 -207 18 -207 0 -211 0 -225 -22z M847 1838 c-16 -26 -580 -1057 -585 -1070 -2 -4 81 -8 185 -8 l188 1 92 172 c51 95 184 339 297 544 112 205 201 375 198 378 -3 3 -85 5 -183 5 -174 0 -179 -1 -192 -22z M2231 1003 c-22 -22 -43 -51 -46 -66 -19 -76 38 -164 112 -174 54 -7 84 1 122 33 62 52 63 150 1 209 -25 24 -41 30 -90 33 -59 4 -61 4 -99 -35z';

/** Inter, Metrika's UI font, at the weights the renderer can use (it ignores variable fonts). */
export const FONT_FILES = ['Inter-Regular.ttf', 'Inter-Medium.ttf', 'Inter-SemiBold.ttf'].map((f) => asset(`fonts/${f}`));

/** Heavy display face for headlines, values and tags: Archivo Black (SIL OFL, like Metrika's wordmark). */
FONT_FILES.push(asset('fonts/ArchivoBlack-Regular.ttf'));
export const FONT_DISPLAY = 'Archivo Black';

export const CANVAS = { width: 1200, height: 675, margin: 72 } as const;

/** Formats: `card` 16:9 (products, picks), `banner` ~2.4:1 (streak, announcements). */
export const FORMATS = {
  card: { width: 1200, height: 675 },
  banner: { width: 1200, height: 504 },
} as const;
export type Format = keyof typeof FORMATS;

/** Metrika app tokens (dark theme), as hex. See DESIGN.md. */
export const COLORS = {
  bg: '#050706', // near --background, a hint of green
  gold: '#FBBF24', // Metrika amber (advisor accent)
  fire: '#FF6A1F', // MEGACUOTA: the boldest product
  goldLight: '#F4C947', // --pending
  green: '#00CF78', // --primary / --profit
  greenDark: '#27B086', // brand green (logo, TIPS)
  ink: '#F5F5F5', // --foreground
  inkMuted: '#A3A3A3', // secondary text, readable on phones
  inkFaint: '#6B6B6B', // labels, footer
  inkOnGreen: '#05070B', // --primary-foreground
  tile: '#0E1210', // panels
  line: '#FFFFFF', // hairlines, used at low opacity
  win: '#00CF78', // --profit
  loss: '#EE0B2A', // --loss
  draw: '#717171', // --void
} as const;

export const FONT = 'Inter';

/** Type scale (px). Templates pick from this list only. */
export const TYPE = {
  hero: 132, // product name / one big word (display face)
  title: 76, // big statements: "4 WINS IN A ROW" (display face)
  subtitle: 30,
  value: 38, // tile values (display face)
  label: 17, // tile labels, tag, footer
} as const;

/** Accent: `gold` = premium/paid, `fire` = MEGACUOTA (highest odds), `green` = free content and results. */
export type Accent = 'gold' | 'green' | 'fire';

export const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const accentColor = (a: Accent) => (a === 'gold' ? COLORS.goldLight : a === 'fire' ? COLORS.fire : COLORS.green);
/** The shaded fill of an accent (tag pill, primary tile, accent words). */
export const accentShade = (a: Accent) => (a === 'gold' ? 'url(#shadeGold)' : a === 'fire' ? 'url(#shadeFire)' : 'url(#shadeGreen)');

function defs(W: number, H: number, accent: Accent): string {
  const a = accentColor(accent);
  return `<defs>
    <linearGradient id="gold" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${COLORS.goldLight}"/>
      <stop offset="100%" stop-color="${COLORS.gold}"/>
    </linearGradient>
    <linearGradient id="green" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${COLORS.green}"/>
      <stop offset="100%" stop-color="${COLORS.greenDark}"/>
    </linearGradient>
    <linearGradient id="topline" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="${a}" stop-opacity="0"/>
      <stop offset="50%" stop-color="${a}" stop-opacity="1"/>
      <stop offset="100%" stop-color="${a}" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="fadeMark" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${a}" stop-opacity="0.22"/>
      <stop offset="100%" stop-color="${a}" stop-opacity="0.02"/>
    </linearGradient>
    <linearGradient id="shadeWhite" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#FFFFFF"/><stop offset="100%" stop-color="#C9CFCC"/>
    </linearGradient>
    <linearGradient id="shadeGreen" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#5BFFB4"/><stop offset="55%" stop-color="${COLORS.green}"/><stop offset="100%" stop-color="#008F55"/>
    </linearGradient>
    <linearGradient id="shadeGold" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#FFF1A8"/><stop offset="50%" stop-color="${COLORS.gold}"/><stop offset="100%" stop-color="#D97706"/>
    </linearGradient>
    <linearGradient id="shadeFire" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#FFE08A"/><stop offset="45%" stop-color="${COLORS.fire}"/><stop offset="100%" stop-color="#B91C1C"/>
    </linearGradient>
    <linearGradient id="shadeRed" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#FF5A6E"/><stop offset="100%" stop-color="#B80020"/>
    </linearGradient>
    <filter id="shade" x="-10%" y="-20%" width="130%" height="160%">
      <feDropShadow dx="6" dy="7" stdDeviation="0" flood-color="#000000" flood-opacity="1"/>
    </filter>
    <filter id="softShade" x="-10%" y="-20%" width="130%" height="160%">
      <feDropShadow dx="0" dy="10" stdDeviation="12" flood-color="#000000" flood-opacity="0.85"/>
    </filter>
    <filter id="blur" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="90"/></filter>
    <clipPath id="panel"><rect x="24" y="24" width="${W - 48}" height="${H - 48}" rx="28"/></clipPath>
  </defs>`;
}

/**
 * Canvas: black panel with soft brand glows, the "///." mark as a large faint watermark on
 * the right, a hairline border with an accent light on top, the official logo top-left,
 * a tag pill top-right and a quiet footer. Content goes inside.
 */
export function frame(opts: { accent: Accent; tag: string; content: string; format?: Format; lang?: 'en' | 'es' }): string {
  const { width: W, height: H } = FORMATS[opts.format ?? 'card'];
  const M = CANVAS.margin;
  const a = accentColor(opts.accent);
  const tag = esc(opts.tag.toUpperCase());
  const tagW = Math.round(tag.length * 14.5 + 52);
  const markScale = (H * 1.15) / 298;
  const markX = W - 298 * markScale * 0.78;
  const markY = (H - 298 * markScale) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  ${defs(W, H, opts.accent)}
  <rect width="${W}" height="${H}" fill="#000000"/>
  <g clip-path="url(#panel)">
    <rect x="24" y="24" width="${W - 48}" height="${H - 48}" fill="${COLORS.bg}"/>
    <circle cx="${M + 60}" cy="${H * 0.18}" r="${H * 0.42}" fill="${COLORS.greenDark}" opacity="0.35" filter="url(#blur)"/>
    <circle cx="${W - 160}" cy="${H * 0.9}" r="${H * 0.5}" fill="${a}" opacity="0.3" filter="url(#blur)"/>
    <g transform="translate(${markX.toFixed(1)} ${markY.toFixed(1)}) scale(${markScale.toFixed(4)})">
      <g transform="translate(0 298) scale(0.1 -0.1)"><path d="${MARK_PATH}" fill="url(#fadeMark)"/></g>
    </g>
  </g>
  <rect x="24.5" y="24.5" width="${W - 49}" height="${H - 49}" rx="28" fill="none" stroke="${COLORS.line}" stroke-opacity="0.09" stroke-width="1"/>
  <rect x="${W * 0.12}" y="22.5" width="${W * 0.76}" height="4" fill="url(#topline)"/>
  <image href="${LOGO.href}" x="${M}" y="62" height="44" width="${Math.round(44 * LOGO.ratio)}"/>
  <g font-family="${FONT_DISPLAY}" font-weight="900">
    <rect x="${W - M - tagW}" y="62" width="${tagW}" height="44" rx="10" fill="${accentShade(opts.accent)}" filter="url(#softShade)"/>
    <text x="${W - M - tagW / 2}" y="91" text-anchor="middle" font-size="${TYPE.label + 1}" fill="${COLORS.inkOnGreen}" letter-spacing="2">${tag}</text>
  </g>
  ${opts.content}
  <g font-family="${FONT}" font-size="15" font-weight="600" fill="${COLORS.inkMuted}" letter-spacing="2.5">
    <text x="${M}" y="${H - 46}">METRIKA.TIPS</text>
    <text x="${W - M}" y="${H - 46}" text-anchor="end">${opts.lang === 'es' ? '18+ · JUEGA CON RESPONSABILIDAD' : '18+ · PLAY RESPONSIBLY'}</text>
  </g>
</svg>`;
}

/** Shaded fills for headlines: vertical light-to-dark gradients. */
export type Shade = 'white' | 'green' | 'gold' | 'red' | 'fire';
const SHADE: Record<Shade, string> = { white: 'url(#shadeWhite)', green: 'url(#shadeGreen)', gold: 'url(#shadeGold)', red: 'url(#shadeRed)', fire: 'url(#shadeFire)' };

/**
 * Big left-aligned headline in the heavy display face, shaded and with a hard black drop
 * shadow. Parts let one word take another shade: [{ text: 'STAKE ' }, { text: '10', shade: 'gold' }].
 */
export function hero(parts: string | Array<{ text: string; shade?: Shade }>, y: number, size: number, shade: Shade = 'white'): string {
  const list = typeof parts === 'string' ? [{ text: parts }] : parts;
  const spans = list.map((p) => `<tspan fill="${SHADE[p.shade ?? shade]}">${esc(p.text)}</tspan>`).join('');
  return `<text x="${CANVAS.margin - 4}" y="${y}" font-family="${FONT_DISPLAY}" font-size="${size}" font-weight="900" letter-spacing="${(-size * 0.01).toFixed(1)}" filter="url(#shade)" xml:space="preserve">${spans}</text>`;
}

/** Largest size (≤ max) that keeps a display-face line inside the content width. */
export function fitSize(text: string, max: number, width = 1056): number {
  const perChar = 0.78; // Archivo Black caps, in em
  return Math.min(max, Math.floor(width / (text.length * perChar)));
}

/** One line of secondary text under the headline. */
export function subtitle(text: string, y: number, fill: string = COLORS.inkMuted, weight = 400): string {
  return `<text x="${CANVAS.margin}" y="${y}" font-family="${FONT}" font-size="${TYPE.subtitle}" font-weight="${weight}" fill="${fill}">${esc(text)}</text>`;
}

export interface Tile {
  label: string;
  value: string;
  /** Filled with the accent: the price or the key number. One per image at most. */
  primary?: boolean;
  /** Value struck through (a real usual price only). */
  strike?: boolean;
  /** Filled green: a good win streak (3 in a row or more). Allowed next to the primary tile. */
  streak?: boolean;
}

/** Estimated width of a tile from its text (Inter metrics, rounded up). */
export function tileWidth(t: Tile): number {
  return Math.round(Math.max(t.label.length * 11.5, t.value.length * 28) + 56);
}

/**
 * A left-aligned row of stat tiles (label on top, value below), like the FAIR PROB / STAKE
 * tiles on Metrika's pick cards. Every value comes from the data.
 */
export function tiles(items: Tile[], y: number, accent: Accent, height = 104): string {
  const gap = 16;
  let x = CANVAS.margin;
  const a = accentShade(accent);
  const parts = items.map((t) => {
    const w = tileWidth(t);
    const filled = t.primary || t.streak;
    const fill = t.streak ? 'url(#shadeGreen)' : a;
    const bg = filled
      ? `<rect x="${x}" y="${y}" width="${w}" height="${height}" rx="16" fill="${fill}" filter="url(#softShade)"/>`
      : `<rect x="${x}" y="${y}" width="${w}" height="${height}" rx="16" fill="#141816" stroke="${COLORS.line}" stroke-opacity="0.22" stroke-width="2" filter="url(#softShade)"/>`;
    const ink = filled ? COLORS.inkOnGreen : COLORS.ink;
    const labelY = y + height * 0.36;
    const valueY = y + height * 0.78;
    const label = `<text x="${x + 28}" y="${labelY}" font-size="${TYPE.label - 1}" font-weight="600" letter-spacing="2.5" fill="${filled ? COLORS.inkOnGreen : COLORS.inkMuted}" fill-opacity="${filled ? 0.75 : 1}">${esc(t.label.toUpperCase())}</text>`;
    const value = `<text x="${x + 28}" y="${valueY}" font-family="${FONT_DISPLAY}" font-size="${TYPE.value}" font-weight="900" fill="${ink}">${esc(t.value)}</text>`;
    const strike = t.strike
      ? `<rect x="${x + 24}" y="${valueY - 15}" width="${t.value.length * 24.5}" height="5" fill="${COLORS.loss}"/>`
      : '';
    x += w + gap;
    return bg + label + value + strike;
  });
  return `<g font-family="${FONT}">${parts.join('')}</g>`;
}
