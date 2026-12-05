/**
 * Metrika design system for generated images. Every template builds on these tokens
 * and on `frame()`, so all images share the same canvas, border, logo and type.
 * The design agent may only choose among the options exposed here (see DESIGN.md).
 */

export const CANVAS = { width: 1200, height: 675, margin: 72 } as const;

/** Formats: `card` 16:9 (products, picks), `banner` ~2.4:1 (streak, announcements). */
export const FORMATS = {
  card: { width: 1200, height: 675 },
  banner: { width: 1200, height: 504 },
} as const;
export type Format = keyof typeof FORMATS;

export const COLORS = {
  bgCenter: '#16351f',
  bgMid: '#0d1410',
  bgEdge: '#070908',
  gold: '#d4a43a',
  goldLight: '#f6d27a',
  green: '#34d399',
  greenDark: '#10b981',
  ink: '#ffffff',
  inkMuted: '#d1d5db',
  inkOnGreen: '#06110b',
  chip: '#111a14',
  win: '#34d399',
  loss: '#f87171',
  draw: '#60a5fa',
} as const;

export const FONT = 'Helvetica Neue, Helvetica, Arial, sans-serif';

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
  <g transform="translate(${M} 104)">
    <rect x="0" y="-40" width="52" height="52" rx="12" fill="url(#green)"/>
    <text x="26" y="-4" text-anchor="middle" font-family="${FONT}" font-size="30" font-weight="800" fill="${COLORS.inkOnGreen}">M</text>
    <text x="70" y="0" font-family="${FONT}" font-size="${TYPE.brand}" font-weight="800" fill="${COLORS.ink}" letter-spacing="2">METRIKA<tspan fill="${COLORS.green}" font-size="24" font-weight="700">TIPS</tspan></text>
  </g>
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
