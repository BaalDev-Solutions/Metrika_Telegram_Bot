/**
 * Metrika design system for generated images. Every template builds on these tokens
 * and on `frame()`, so all images share the same canvas, border, logo and type.
 * The design agent may only choose among the options exposed here (see DESIGN.md).
 * Logo, colours and font are Metrika's own (assets/brand, Metrika app tokens).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const asset = (path: string) => fileURLToPath(new URL(`../../assets/${path}`, import.meta.url));

/** Official METRIKA TIPS lockup for dark backgrounds (white METRIKA, green TIPS), 1266 × 192. */
const LOGO = { href: `data:image/png;base64,${readFileSync(asset('brand/metrika-tips-logo.png')).toString('base64')}`, ratio: 1266 / 192 };

/** Inter, Metrika's UI font, at the weights the renderer can use (it ignores variable fonts). */
export const FONT_FILES = ['Inter-Regular.ttf', 'Inter-Medium.ttf', 'Inter-SemiBold.ttf'].map((f) => asset(`fonts/${f}`));

export const CANVAS = { width: 1200, height: 675, margin: 72 } as const;

/** Formats: `card` 16:9 (products, picks), `banner` ~2.4:1 (streak, announcements). */
export const FORMATS = {
  card: { width: 1200, height: 675 },
  banner: { width: 1200, height: 504 },
} as const;
export type Format = keyof typeof FORMATS;

/** Metrika app tokens (dark theme), as hex. See DESIGN.md. */
export const COLORS = {
  bgCenter: '#0A2A1B', // green glow, like Metrika's pick cards
  bgMid: '#04120B',
  bgEdge: '#000000', // --background
  gold: '#FBBF24', // Metrika amber (advisor accent)
  goldLight: '#F4C947', // --pending
  green: '#00CF78', // --primary / --profit
  greenDark: '#27B086', // brand green (logo, TIPS)
  ink: '#F5F5F5', // --foreground
  inkMuted: '#A3A3A3', // between --muted-foreground and --foreground, readable on phones
  inkOnGreen: '#05070B', // --primary-foreground
  chip: '#1B1B1B', // --card
  win: '#00CF78', // --profit
  loss: '#EE0B2A', // --loss
  draw: '#717171', // --void
} as const;

export const FONT = 'Inter';

/** Type scale (px). Templates pick from this list only. */
export const TYPE = {
  hero: 190, // product name / one big word
  title: 96, // big numbers: "4 WINS IN A ROW"
  subtitle: 34,
  chip: 34,
  brand: 34,
  label: 24,
} as const;

/** Accent of the frame border and hero text. `gold` = premium/paid, `green` = free/results. */
export type Accent = 'gold' | 'green';

export const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function defs(): string {
  return `<defs>
    <radialGradient id="glow" cx="50%" cy="42%" r="65%">
      <stop offset="0%" stop-color="${COLORS.bgCenter}"/>
      <stop offset="60%" stop-color="${COLORS.bgMid}"/>
      <stop offset="100%" stop-color="${COLORS.bgEdge}"/>
    </radialGradient>
    <linearGradient id="gold" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${COLORS.goldLight}"/>
      <stop offset="50%" stop-color="${COLORS.gold}"/>
      <stop offset="100%" stop-color="${COLORS.goldLight}"/>
    </linearGradient>
    <linearGradient id="green" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="${COLORS.green}"/>
      <stop offset="100%" stop-color="${COLORS.greenDark}"/>
    </linearGradient>
  </defs>`;
}

/** Canvas, background, accent border, logo top-left and a tag top-right. Content goes inside. */
export function frame(opts: { accent: Accent; tag: string; content: string; format?: Format }): string {
  const { width: W, height: H } = FORMATS[opts.format ?? 'card'];
  const M = CANVAS.margin;
  const tagColor = opts.accent === 'gold' ? COLORS.goldLight : COLORS.green;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  ${defs()}
  <rect width="${W}" height="${H}" fill="url(#glow)"/>
  <rect x="24" y="24" width="${W - 48}" height="${H - 48}" rx="36" fill="none" stroke="url(#${opts.accent})" stroke-width="4"/>
  <image href="${LOGO.href}" x="${M}" y="64" height="48" width="${Math.round(48 * LOGO.ratio)}"/>
  <text x="${W - M}" y="100" text-anchor="end" font-family="${FONT}" font-size="${TYPE.label}" font-weight="700" fill="${tagColor}" letter-spacing="6">${esc(opts.tag.toUpperCase())}</text>
  ${opts.content}
</svg>`;
}

/** A centred row of pill chips. `primary` = filled green, otherwise outlined. */
export function chips(items: Array<{ text: string; width: number; primary?: boolean }>, y: number): string {
  const gap = 32;
  const total = items.reduce((sum, c) => sum + c.width, 0) + gap * (items.length - 1);
  let x = CANVAS.width / 2 - total / 2;
  const parts = items.map((c) => {
    const rect = c.primary
      ? `<rect x="${x}" y="${y}" width="${c.width}" height="76" rx="38" fill="url(#green)"/>`
      : `<rect x="${x}" y="${y}" width="${c.width}" height="76" rx="38" fill="${COLORS.chip}" stroke="${COLORS.green}" stroke-width="2"/>`;
    const text = `<text x="${x + c.width / 2}" y="${y + 50}" text-anchor="middle" fill="${c.primary ? COLORS.inkOnGreen : COLORS.ink}">${esc(c.text)}</text>`;
    x += c.width + gap;
    return rect + text;
  });
  return `<g font-family="${FONT}" font-size="${TYPE.chip}" font-weight="700">${parts.join('')}</g>`;
}
