/**
 * Five prototypes of the clip shown above the bot's description (before the Start button).
 *   pnpm exec tsx scripts/intro-prototypes.ts          → media/prototypes/proto-<A..E>.gif + .mp4
 *   pnpm exec tsx scripts/intro-prototypes.ts stills   → media/prototypes/sheet-<A..E>.png (to review)
 *   pnpm exec tsx scripts/intro-prototypes.ts C        → only prototype C
 * All of them stay inside DESIGN.md: near-black and brand green, Archivo Black + Inter,
 * shaded fills, hard black shadows, the official logo and the "///." mark.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';
import { COLORS, FONT, FONT_DISPLAY, FONT_FILES } from '../src/images/brand.js';

const W = 960;
const H = 540;
const FPS = 25;
const root = (p: string) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const render = (svg: string) => new Resvg(svg, { font: { loadSystemFonts: false, fontFiles: FONT_FILES, defaultFontFamily: FONT } }).render().asPng();
const uri = (png: Buffer) => `data:image/png;base64,${png.toString('base64')}`;
const svgOpen = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`;

const LOGO = uri(readFileSync(root('assets/brand/metrika-tips-logo.png'))); // 1266 × 192
const LOGO_RATIO = 1266 / 192;
const MARK =
  'M2468 2220 c-272 -6 -247 7 -347 -186 -38 -73 -121 -224 -184 -336 -165 -291 -507 -918 -507 -930 0 -5 91 -8 234 -6 279 4 258 -6 343 163 31 61 113 211 183 335 70 124 146 261 170 305 23 44 112 207 198 363 85 156 151 286 146 290 -5 4 -111 5 -236 2z M1496 2018 c-7 -13 -92 -167 -189 -343 -96 -176 -240 -439 -319 -585 -80 -146 -153 -280 -162 -297 l-17 -33 218 0 218 0 340 622 c187 342 341 630 343 640 3 17 -10 18 -207 18 -207 0 -211 0 -225 -22z M847 1838 c-16 -26 -580 -1057 -585 -1070 -2 -4 81 -8 185 -8 l188 1 92 172 c51 95 184 339 297 544 112 205 201 375 198 378 -3 3 -85 5 -183 5 -174 0 -179 -1 -192 -22z M2231 1003 c-22 -22 -43 -51 -46 -66 -19 -76 38 -164 112 -174 54 -7 84 1 122 33 62 52 63 150 1 209 -25 24 -41 30 -90 33 -59 4 -61 4 -99 -35z';

const DEFS = `<defs>
  <linearGradient id="white" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#FFFFFF"/><stop offset="100%" stop-color="#C9CFCC"/></linearGradient>
  <linearGradient id="green" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#5BFFB4"/><stop offset="55%" stop-color="${COLORS.green}"/><stop offset="100%" stop-color="#008F55"/></linearGradient>
  <linearGradient id="area" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${COLORS.green}" stop-opacity="0.34"/><stop offset="100%" stop-color="${COLORS.green}" stop-opacity="0"/></linearGradient>
  <filter id="blur" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="80"/></filter>
  <filter id="glow" x="-200%" y="-200%" width="500%" height="500%"><feGaussianBlur stdDeviation="9"/></filter>
</defs>`;

/** `en` as an extra argument renders the English version (prototype C and the button). */
const EN = process.argv.includes('en');
const tr = (es: string, en: string) => (EN ? en : es);

const clamp = (x: number) => Math.max(0, Math.min(1, x));
const easeOut = (x: number) => 1 - (1 - clamp(x)) ** 3;
const WHITE = 'url(#white)';
const GREEN = 'url(#green)';
/** Archivo Black capitals are up to 0.75 em wide: the largest size that fits `width`. */
const fit = (text: string, max: number, width: number) => Math.min(max, width / (text.length * 0.75));

type TextOpts = { fill?: string; anchor?: 'start' | 'middle' | 'end'; shadow?: string | false; op?: number; scale?: number; dy?: number; dx?: number; text?: boolean; spacing?: number };
/** Heavy text with the system's hard shadow (drawn as an offset copy, sharper and faster than a filter). */
function T(text: string, x: number, y: number, size: number, o: TextOpts = {}): string {
  const op = o.op ?? 1;
  if (op <= 0) return '';
  const attrs = `text-anchor="${o.anchor ?? 'middle'}" font-family="${o.text ? FONT : FONT_DISPLAY}" font-weight="${o.text ? 600 : 400}" font-size="${size}" letter-spacing="${o.spacing ?? 0}"`;
  const shadow = o.shadow === false || o.text ? '' : `<text x="${size * 0.055}" y="${size * 0.065}" ${attrs} fill="${o.shadow ?? '#000000'}">${text}</text>`;
  return `<g transform="translate(${x + (o.dx ?? 0)}, ${y + (o.dy ?? 0)}) scale(${o.scale ?? 1})" opacity="${op}">${shadow}<text ${attrs} fill="${o.fill ?? WHITE}">${text}</text></g>`;
}
/** Entrances. `slam`: lands from oversized. `rise`: comes up. `slide`: comes in from the left. */
const slam = (t: number, d = 0): TextOpts => ({ op: clamp((t - d) / 0.1), scale: 1 + 0.7 * (1 - easeOut((t - d) / 0.32)) });
const rise = (t: number, d = 0): TextOpts => ({ op: easeOut((t - d) / 0.4), dy: (1 - easeOut((t - d) / 0.4)) * 28 });
const slide = (t: number, d = 0): TextOpts => ({ op: easeOut((t - d) / 0.35), dx: -(1 - easeOut((t - d) / 0.35)) * 70 });

const logo = (x: number, y: number, h: number, op = 1) => `<image href="${LOGO}" x="${x}" y="${y}" width="${h * LOGO_RATIO}" height="${h}" opacity="${op}"/>`;
/** Green pill with black heavy text. `cx, cy` is its centre. */
function pill(text: string, cx: number, cy: number, w: number, h: number, size: number, fill: string = GREEN, ink: string = COLORS.inkOnGreen): string {
  return `<rect x="${cx - w / 2}" y="${cy - h / 2}" width="${w}" height="${h}" rx="${h / 2}" fill="${fill}"/><text x="${cx}" y="${cy + size * 0.36}" text-anchor="middle" font-family="${FONT_DISPLAY}" font-size="${size}" letter-spacing="2" fill="${ink}">${text}</text>`;
}
/** The call to action: pulsing INICIAR button and arrows that point at the real Start button below the clip. */
function cta(t: number, cx: number, cy: number, o: { fill?: string; ink?: string; arrow?: string } = {}): string {
  const p = easeOut((t - 0.3) / 0.4);
  if (p <= 0) return '';
  const k = 1 + 0.04 * Math.sin(t * 6.5);
  const ay = cy + 78 + Math.abs(Math.sin(t * 4.4)) * 12;
  const arrow = (y: number, op: number) =>
    `<path d="M ${cx - 24} ${y} L ${cx} ${y + 26} L ${cx + 24} ${y}" fill="none" stroke="${o.arrow ?? COLORS.green}" stroke-width="8" stroke-linecap="round" stroke-linejoin="round" opacity="${op}"/>`;
  return `<g opacity="${p}">${pill(tr('INICIAR', 'START'), cx, cy, 380 * k, 92 * k, 46, o.fill ?? GREEN, o.ink ?? COLORS.inkOnGreen)}${arrow(ay, 1)}${arrow(ay + 28, 0.45)}</g>`;
}
const glows = `<circle cx="${W * 0.5}" cy="${H * 1.05}" r="260" fill="${COLORS.green}" opacity="0.24" filter="url(#blur)"/><circle cx="${W * 0.92}" cy="-20" r="200" fill="${COLORS.greenDark}" opacity="0.18" filter="url(#blur)"/>`;
const watermark = (op: number) => `<g transform="translate(${W - 520}, ${H + 40}) scale(0.24, -0.24)" opacity="${op}"><path d="${MARK}" fill="${COLORS.green}"/></g>`;
/** Static backgrounds are rendered once (the blur is the slow part) and reused in every frame. */
const still = (body: string) => `<image href="${uri(render(`${svgOpen}${DEFS}${body}</svg>`))}" width="${W}" height="${H}"/>`;

type Proto = { name: string; seconds: number[]; draw: (i: number, t: number, time: number, total: number) => string; fade?: boolean };

// ───────────────────────────── A · IMPACTO ─────────────────────────────
// Huge centred words that slam in, with a green flash on every cut.
const bgA = still(`<rect width="${W}" height="${H}" fill="${COLORS.bg}"/>${glows}${watermark(0.09)}`);
const A: Proto = {
  name: 'A',
  seconds: [1.6, 2.3, 2.3, 2.8, 2.8],
  draw: (i, t) => {
    const flash = `<rect width="${W}" height="${H}" fill="${COLORS.green}" opacity="${0.55 * (1 - clamp(t / 0.16))}"/>`;
    const bar = (y: number, d: number) => `<rect x="${W / 2 - 430 * easeOut((t - d) / 0.4)}" y="${y}" width="${860 * easeOut((t - d) / 0.4)}" height="8" fill="${COLORS.green}"/>`;
    const s = [
      () => logo((W - 640) / 2, H / 2 - 70, 640 / LOGO_RATIO, easeOut(t / 0.4)) + bar(H / 2 + 60, 0.3) + T('INTELIGENCIA ARTIFICIAL · APUESTAS DEPORTIVAS', W / 2, H / 2 + 110, 20, { text: true, fill: COLORS.inkMuted, spacing: 3, ...rise(t, 0.4) }),
      () => T('LA IA QUE GANA', W / 2, 240, fit('LA IA QUE GANA', 110, 880), slam(t)) + bar(274, 0.3) + T('A LAS CASAS DE APUESTAS', W / 2, 372, fit('A LAS CASAS DE APUESTAS', 110, 880), { fill: GREEN, ...slam(t, 0.35) }),
      () => T('CREADA POR LOS MEJORES', W / 2, 220, fit('CREADA POR LOS MEJORES', 110, 880), slam(t)) + T('INVESTIGADORES', W / 2, 340, fit('INVESTIGADORES', 110, 880), { fill: GREEN, ...slam(t, 0.35) }) + T('FÍSICA · DATOS · IA', W / 2, 404, 22, { text: true, fill: COLORS.inkMuted, spacing: 5, ...rise(t, 0.7) }),
      () => T(`+${Math.round(20 * easeOut(t / 0.9))}%`, W / 2, 290, 230, { fill: GREEN, ...slam(t) }) + T('YIELD VERIFICADO', W / 2, 376, 60, slam(t, 0.5)) + T('EN MÁS DE 8.000 APUESTAS', W / 2, 428, 26, { text: true, fill: COLORS.inkMuted, spacing: 3, ...rise(t, 0.8) }),
      () => T('TU PRIMER PICK', W / 2, 150, 72, slam(t)) + T('GRATIS', W / 2, 232, 84, { fill: GREEN, ...slam(t, 0.2) }) + cta(t, W / 2, 330),
    ];
    return bgA + s[i]() + flash;
  },
};

// ───────────────────────────── B · TARJETA METRIKA ─────────────────────────────
// The design system's own frame: panel, logo top-left, tag pill, left-aligned headline, footer.
// Cuts are made by the "///" stripes of the logo sweeping across.
const bgB = still(`<rect width="${W}" height="${H}" fill="#000000"/>
  <clipPath id="panel"><rect x="14" y="14" width="${W - 28}" height="${H - 28}" rx="26"/></clipPath>
  <g clip-path="url(#panel)"><rect width="${W}" height="${H}" fill="${COLORS.bg}"/>
    <circle cx="80" cy="40" r="210" fill="${COLORS.green}" opacity="0.2" filter="url(#blur)"/><circle cx="${W - 60}" cy="${H - 20}" r="230" fill="${COLORS.green}" opacity="0.24" filter="url(#blur)"/>
    <g transform="translate(${W - 600}, ${H + 90}) scale(0.3, -0.3)" opacity="0.1"><path d="${MARK}" fill="${COLORS.green}"/></g></g>
  <rect x="14" y="14" width="${W - 28}" height="${H - 28}" rx="26" fill="none" stroke="#FFFFFF" stroke-opacity="0.12" stroke-width="1.5"/>
  <rect x="${W / 2 - 220}" y="13" width="440" height="3" fill="${COLORS.green}"/>
  ${logo(54, 48, 34)}
  ${pill('PICKS GRATIS', W - 54 - 104, 65, 208, 40, 17)}
  <text x="54" y="${H - 42}" font-family="${FONT}" font-weight="600" font-size="14" letter-spacing="2" fill="${COLORS.inkFaint}">METRIKA.TIPS</text>
  <text x="${W - 54}" y="${H - 42}" text-anchor="end" font-family="${FONT}" font-weight="600" font-size="14" letter-spacing="2" fill="${COLORS.inkFaint}">+18 · JUEGA CON RESPONSABILIDAD</text>`);
const B: Proto = {
  name: 'B',
  seconds: [1.6, 2.4, 2.4, 2.8, 2.8],
  draw: (i, t) => {
    const X = 56;
    const L = (s: string, y: number, max: number, o: TextOpts = {}) => T(s, X, y, fit(s, max, 840), { anchor: 'start', ...o });
    const stripes = [0, 1, 2]
      .map((k) => {
        const x = -700 + (W + 1300) * clamp(t / 0.42) + k * 150;
        return `<polygon points="${x},${H + 20} ${x + 110},${H + 20} ${x + 420},-20 ${x + 310},-20" fill="${k === 2 ? '#FFFFFF' : COLORS.green}"/>`;
      })
      .join('');
    const s = [
      () => logo(X, 205, 100, easeOut((t - 0.2) / 0.4)) + L('LA INTELIGENCIA ARTIFICIAL DE LAS APUESTAS', 372, 30, { text: true, fill: COLORS.inkMuted, spacing: 2, ...slide(t, 0.45) }),
      () => L('LA IA QUE GANA', 262, 104, slide(t, 0.2)) + L('A LAS CASAS DE APUESTAS', 352, 62, { fill: GREEN, ...slide(t, 0.4) }) + L('Picks diarios elegidos por inteligencia artificial', 408, 30, { text: true, fill: COLORS.inkMuted, ...slide(t, 0.6) }),
      () => L('CREADA POR LOS MEJORES', 250, 62, slide(t, 0.2)) + L('INVESTIGADORES', 350, 104, { fill: GREEN, ...slide(t, 0.4) }) + L('Física · Datos · Inteligencia artificial', 408, 30, { text: true, fill: COLORS.inkMuted, ...slide(t, 0.6) }),
      () => {
        const n = Math.round(20 * easeOut((t - 0.2) / 0.9));
        const tile = (x: number, label: string, value: string, d: number) => {
          const p = easeOut((t - d) / 0.35);
          return `<g opacity="${p}" transform="translate(0, ${(1 - p) * 20})"><rect x="${x}" y="356" width="270" height="92" rx="16" fill="${COLORS.tile}" stroke="#FFFFFF" stroke-opacity="0.1"/><text x="${x + 22}" y="388" font-family="${FONT}" font-weight="600" font-size="15" letter-spacing="2" fill="${COLORS.inkMuted}">${label}</text><text x="${x + 22}" y="430" font-family="${FONT_DISPLAY}" font-size="34" fill="#FFFFFF">${value}</text></g>`;
        };
        return T(`+${n}%`, X, 306, 150, { anchor: 'start', fill: GREEN, ...slide(t, 0.2) }) + T('YIELD', 540, 242, 50, { anchor: 'start', ...slide(t, 0.45) }) + T('VERIFICADO', 540, 300, 50, { anchor: 'start', ...slide(t, 0.55) }) + tile(X, 'APUESTAS', '+8.000', 0.8) + tile(X + 290, 'MERCADOS', 'DECENAS', 0.95);
      },
      () => L('TU PRIMER PICK', 190, 70, slide(t, 0.2)) + L('GRATIS', 272, 88, { fill: GREEN, ...slide(t, 0.35) }) + cta(t - 0.2, W / 2, 346),
    ];
    return bgB + s[i]() + (t < 0.42 ? stripes : '');
  },
};

// ───────────────────────────── C · LA CURVA ─────────────────────────────
// A profit curve draws itself across the whole clip while the text explains it.
// The curve is decoration (no axis, no values): it shows direction, not data.
const bgC = still(`<rect width="${W}" height="${H}" fill="${COLORS.bg}"/>${glows}
  ${Array.from({ length: 16 }, (_, k) => `<line x1="${k * 64}" y1="0" x2="${k * 64}" y2="${H}" stroke="#FFFFFF" stroke-opacity="0.045"/>`).join('')}
  ${Array.from({ length: 9 }, (_, k) => `<line x1="0" y1="${k * 64 + 14}" x2="${W}" y2="${k * 64 + 14}" stroke="#FFFFFF" stroke-opacity="0.045"/>`).join('')}
  ${logo(48, 40, 30)}`);
const CURVE = Array.from({ length: 121 }, (_, k) => {
  const x = k / 120;
  return [x * W, 500 - 330 * x ** 1.25 - 22 * Math.sin(x * 21) * (1 - x * 0.4) - 12 * Math.sin(x * 47 + 1)] as const;
});
const C: Proto = {
  name: 'C',
  seconds: [1.6, 2.4, 2.4, 2.8, 2.8],
  draw: (i, t, time, total) => {
    const upto = Math.max(2, Math.round(clamp((time + 0.6) / (total - 1.2)) * 120));
    const pts = CURVE.slice(0, upto + 1);
    const d = pts.map(([x, y], k) => `${k ? 'L' : 'M'} ${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
    const [hx, hy] = pts[pts.length - 1];
    const curve = `<path d="${d} L ${hx} ${H} L 0 ${H} Z" fill="url(#area)"/><path d="${d}" fill="none" stroke="${COLORS.green}" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"/>
      <circle cx="${hx}" cy="${hy}" r="16" fill="${COLORS.green}" opacity="0.7" filter="url(#glow)"/><circle cx="${hx}" cy="${hy}" r="8" fill="#FFFFFF"/>`;
    const X = 52;
    const L = (s: string, y: number, max: number, w: number, o: TextOpts = {}) => T(s, X, y, fit(s, max, w), { anchor: 'start', ...o });
    const s = [
      () => logo(X, 190, 92, easeOut(t / 0.4)) + L(tr('LA INTELIGENCIA ARTIFICIAL DE LAS APUESTAS', 'ARTIFICIAL INTELLIGENCE FOR SPORTS BETTING'), 340, 26, 800, { text: true, fill: COLORS.inkMuted, spacing: 2, ...rise(t, 0.35) }),
      () => L(tr('LA IA QUE GANA', 'THE AI THAT'), 190, 96, 760, rise(t)) + L(tr('A LAS CASAS', 'BEATS THE'), 280, 84, 760, { fill: GREEN, ...rise(t, 0.2) }) + L(tr('DE APUESTAS', 'BOOKIES'), 364, 84, 760, { fill: GREEN, ...rise(t, 0.35) }),
      () => L(tr('CREADA POR', 'BUILT BY'), 180, 70, 700, rise(t)) + L(tr('LOS MEJORES', 'THE BEST'), 256, 70, 700, rise(t, 0.15)) + L(tr('INVESTIGADORES', 'RESEARCHERS'), 350, 84, 700, { fill: GREEN, ...rise(t, 0.3) }),
      () => L(`+${Math.round(20 * easeOut(t / 0.9))}%`, 250, 200, 900, { fill: GREEN, ...rise(t) }) + L(tr('YIELD VERIFICADO', 'VERIFIED YIELD'), 330, 60, 620, rise(t, 0.45)) + L(tr('EN MÁS DE 8.000 APUESTAS', 'ACROSS 8,000+ BETS'), 378, 26, 620, { text: true, fill: COLORS.inkMuted, spacing: 3, ...rise(t, 0.7) }),
      () => L(tr('TU PRIMER PICK', 'YOUR FIRST PICK'), 170, 72, 700, rise(t)) + L(tr('GRATIS', 'FREE'), 256, 92, 700, { fill: GREEN, ...rise(t, 0.15) }) + cta(t, 242, 340),
    ];
    return bgC + curve + `<rect width="${W * 0.62}" height="${H}" fill="${COLORS.bg}" opacity="0.5"/>` + s[i]();
  },
};

// ───────────────────────────── D · VERDE TOTAL ─────────────────────────────
// Poster cuts: full-green slides with black type alternate with black slides with green type.
const D_COLORS = ['#050706', COLORS.green, '#050706', COLORS.green, '#050706'];
const D: Proto = {
  name: 'D',
  seconds: [1.6, 2.3, 2.3, 2.8, 2.8],
  fade: false,
  draw: (i, t) => {
    const p = easeOut(t / 0.3);
    const onGreen = D_COLORS[i] === COLORS.green;
    const ink = onGreen ? '#050706' : GREEN;
    const hi = onGreen ? '#FFFFFF' : WHITE;
    const sh = onGreen ? '#008F55' : '#000000';
    const big = (s: string, y: number, max: number, o: TextOpts = {}) => T(s, W / 2, y, fit(s, max, 890), { shadow: sh, ...o });
    const mark = `<g transform="translate(${W - 470}, ${H + 60}) scale(0.26, -0.26)" opacity="${onGreen ? 0.14 : 0.1}"><path d="${MARK}" fill="${onGreen ? '#000000' : COLORS.green}"/></g>`;
    const s = [
      () => logo((W - 680) / 2, H / 2 - 52, 680 / LOGO_RATIO),
      () => big('LA IA', 170, 130, { fill: hi }) + big('QUE GANA', 300, 130, { fill: ink }) + big('A LAS CASAS DE APUESTAS', 400, 64, { fill: ink, ...rise(t, 0.3) }),
      () => big('CREADA POR LOS MEJORES', 190, 64, { fill: hi }) + big('INVESTIGADORES', 320, 130, { fill: ink }) + big('FÍSICA · DATOS · IA', 400, 40, { fill: hi, ...rise(t, 0.3) }),
      () => big(`+${Math.round(20 * easeOut(t / 0.9))}%`, 290, 250, { fill: ink }) + big('YIELD VERIFICADO', 380, 70, { fill: hi, ...rise(t, 0.4) }) + big('EN MÁS DE 8.000 APUESTAS', 440, 36, { fill: ink, ...rise(t, 0.6) }),
      () => big('TU PRIMER PICK', 160, 84, { fill: hi }) + big('GRATIS', 256, 100, { fill: ink }) + cta(t, W / 2, 350),
    ];
    const prev = D_COLORS[(i + D_COLORS.length - 1) % D_COLORS.length];
    return `<rect width="${W}" height="${H}" fill="${prev}"/><g transform="translate(${(1 - p) * W}, 0)"><rect width="${W}" height="${H}" fill="${D_COLORS[i]}"/>${mark}${s[i]()}</g>`;
  },
};

// ───────────────────────────── E · EL NÚMERO PRIMERO ─────────────────────────────
// Opens on the +20% (the hook must land in the first second), and closes with logo + button.
// A green ticker keeps moving at the bottom.
const bgE = still(`<rect width="${W}" height="${H}" fill="${COLORS.bg}"/>${glows}${watermark(0.08)}`);
const TICK = ['PICKS GRATIS CADA DÍA', 'IA DE APUESTAS DEPORTIVAS', '+20% YIELD VERIFICADO'];
const SLOT = 400; // each phrase sits centred in a slot of fixed width, so the loop is seamless
const E: Proto = {
  name: 'E',
  seconds: [3.0, 2.4, 2.4, 3.2],
  draw: (i, t, time) => {
    const x = -((time * 110) % (SLOT * TICK.length));
    const items = Array.from({ length: 7 }, (_, k) => {
      const cx = x + k * SLOT + SLOT / 2;
      if (cx < -SLOT / 2 || cx > W + SLOT / 2) return ''; // fully off-canvas text crashes the renderer
      return `<text x="${cx}" y="${H - 28}" text-anchor="middle" font-family="${FONT_DISPLAY}" font-size="20" letter-spacing="1" fill="${COLORS.inkOnGreen}">${TICK[k % TICK.length]}</text><text x="${cx + SLOT / 2}" y="${H - 28}" text-anchor="middle" font-family="${FONT_DISPLAY}" font-size="20" fill="${COLORS.inkOnGreen}" opacity="0.5">///</text>`;
    }).join('');
    const ticker = `<rect x="0" y="${H - 62}" width="${W}" height="50" fill="${GREEN}"/>${items}`;
    const s = [
      () => T(`+${Math.round(20 * easeOut(t / 1.0))}%`, W / 2, 268, 270, { fill: GREEN, ...slam(t) }) + T('YIELD VERIFICADO', W / 2, 356, 64, slam(t, 0.6)) + T('EN MÁS DE 8.000 APUESTAS', W / 2, 410, 28, { text: true, fill: COLORS.inkMuted, spacing: 3, ...rise(t, 0.9) }),
      () => T('LA IA QUE GANA', W / 2, 220, fit('LA IA QUE GANA', 110, 880), slam(t)) + T('A LAS CASAS DE APUESTAS', W / 2, 340, fit('A LAS CASAS DE APUESTAS', 110, 880), { fill: GREEN, ...slam(t, 0.3) }),
      () => T('CREADA POR LOS MEJORES', W / 2, 210, fit('CREADA POR LOS MEJORES', 110, 880), slam(t)) + T('INVESTIGADORES', W / 2, 326, fit('INVESTIGADORES', 110, 880), { fill: GREEN, ...slam(t, 0.3) }) + T('FÍSICA · DATOS · IA', W / 2, 390, 22, { text: true, fill: COLORS.inkMuted, spacing: 5, ...rise(t, 0.6) }),
      () => logo((W - 380) / 2, 56, 380 / LOGO_RATIO, easeOut(t / 0.4)) + T('TU PRIMER PICK, GRATIS', W / 2, 206, fit('TU PRIMER PICK, GRATIS', 80, 880), slam(t, 0.15)) + cta(t, W / 2, 296),
    ];
    return bgE + s[i]() + ticker;
  },
};

const PROTOS = [A, B, C, D, E];

function frame(p: Proto, time: number): string {
  const total = p.seconds.reduce((a, b) => a + b, 0);
  let start = 0;
  let i = 0;
  while (i < p.seconds.length - 1 && time >= start + p.seconds[i]) start += p.seconds[i++];
  const t = time - start;
  const out = p.fade === false ? 1 : clamp((p.seconds[i] - t) / 0.18);
  return `${svgOpen}${DEFS}<rect width="${W}" height="${H}" fill="${COLORS.bg}"/><g opacity="${out}">${p.draw(i, t, time, total)}</g>
    <rect x="0" y="${H - 6}" width="${W}" height="6" fill="#000000" opacity="0.5"/><rect x="0" y="${H - 6}" width="${W * (time / total)}" height="6" fill="#FFFFFF"/></svg>`;
}

const out = root('media/prototypes');
mkdirSync(out, { recursive: true });
const ff = (args: string[]) => execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...args]);
const arg = process.argv[2] === 'en' ? undefined : process.argv[2];
const sfx = EN ? '-en' : '';
const only = process.argv.slice(2).find((a) => /^[A-E]$/i.test(a));
const chosen = PROTOS.filter((p) => !only || p.name === only.toUpperCase());

for (const p of chosen) {
  const total = p.seconds.reduce((a, b) => a + b, 0);
  const dir = `${out}/.frames-${p.name}`;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  if (arg === 'stills') {
    let start = 0;
    p.seconds.forEach((s, i) => {
      writeFileSync(`${dir}/${i}.png`, render(frame(p, start + s - 0.35)));
      start += s;
    });
    const n = p.seconds.length;
    ff([...p.seconds.flatMap((_, i) => ['-i', `${dir}/${i}.png`]), '-filter_complex', `${p.seconds.map((_, i) => `[${i}]scale=480:270[s${i}]`).join(';')};${p.seconds.map((_, i) => `[s${i}]`).join('')}hstack=inputs=${n}`, `${out}/sheet-${p.name}${sfx}.png`]);
  } else {
    const n = Math.round(total * FPS);
    for (let f = 0; f < n; f++) writeFileSync(`${dir}/${String(f).padStart(4, '0')}.png`, render(frame(p, f / FPS)));
    ff(['-framerate', String(FPS), '-i', `${dir}/%04d.png`, '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-movflags', '+faststart', `${out}/proto-${p.name}${sfx}.mp4`]);
    ff(['-framerate', String(FPS), '-i', `${dir}/%04d.png`, '-vf', 'fps=15,scale=640:360:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=bayer:bayer_scale=4', '-loop', '0', `${out}/proto-${p.name}${sfx}.gif`]);
  }
  rmSync(dir, { recursive: true, force: true });
  console.log(`${p.name}: ${total.toFixed(1)} s`);
}
