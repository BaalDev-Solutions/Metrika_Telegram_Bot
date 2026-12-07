/**
 * Renders the clip that presents Metrika's AI (Metrika Intelligence 4.0). The bot sends it when a
 * member writes to it: the bot does not chat, the AI at metrika.tips does.
 *   pnpm exec tsx scripts/ai-video.ts          → media/metrika-ai-es.mp4 and media/metrika-ai.mp4
 *   pnpm exec tsx scripts/ai-video.ts stills   → one PNG per slide and language in media/stills
 * Square (720 × 720) so it reads big on a phone; muted, loops. Everything on screen is the
 * product's own: its splash and its start screen with the three tools. No figures, no claims.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';
import { COLORS, FONT, FONT_FILES } from '../src/images/brand.js';

const S = 720;
const FPS = 25;
const GREEN = '#4ADE80';
const PURPLE = '#A78BFA';
const AMBER = '#FBBF24';
const INK = '#F5F5F5';
const MUTED = '#8B8F98';
const root = (p: string) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const render = (svg: string) => new Resvg(svg, { font: { loadSystemFonts: false, fontFiles: FONT_FILES, defaultFontFamily: FONT } }).render().asPng();
const uri = (png: Buffer) => `data:image/png;base64,${png.toString('base64')}`;

type Lang = 'es' | 'en';
const T: Record<Lang, { tagline: string; headline: string; sub: [string, string]; cards: [string, string, string]; cta: [string, string]; button: string }> = {
  es: {
    tagline: 'IA EXPERTA EN APUESTAS DEPORTIVAS',
    headline: '¿Qué analizamos hoy?',
    sub: ['Analizo partidos, creo apuestas, reviso tu historial', 'y gestiono tus bankrolls. Todo con datos reales.'],
    cards: ['¿Qué apuesto hoy?', 'El pulso de hoy', 'Analiza tu yield'],
    cta: ['Habla con una IA experta', 'en apuestas deportivas'],
    button: 'IR A METRIKA',
  },
  en: {
    tagline: 'AI EXPERT IN SPORTS BETTING',
    headline: 'What should we analyze today?',
    sub: ['I analyze matches, create bets, check your history', 'and manage your bankrolls. All with real data.'],
    cards: ['What should I bet today?', 'Today’s pulse', 'Analyze yield'],
    cta: ['Talk to an AI expert', 'in sports betting'],
    button: 'GO TO METRIKA',
  },
};

// The background never moves: rendered once (the blur is the slow part) and reused in every frame.
const BG = uri(
  render(`<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}" viewBox="0 0 ${S} ${S}">
  <defs><filter id="blur" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="90"/></filter></defs>
  <rect width="${S}" height="${S}" fill="${COLORS.bg}"/>
  <ellipse cx="${S * 0.22}" cy="${S * 0.45}" rx="170" ry="330" fill="${GREEN}" opacity="0.13" filter="url(#blur)"/>
  <ellipse cx="${S * 0.8}" cy="${S * 0.55}" rx="170" ry="330" fill="${PURPLE}" opacity="0.15" filter="url(#blur)"/>
</svg>`),
);

const clamp = (x: number) => Math.max(0, Math.min(1, x));
const ease = (x: number) => 1 - (1 - clamp(x)) ** 3;
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const DEFS = `<defs>
  <linearGradient id="gp" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="${GREEN}"/><stop offset="100%" stop-color="${PURPLE}"/></linearGradient>
  <linearGradient id="card" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.07"/><stop offset="100%" stop-color="#FFFFFF" stop-opacity="0.02"/></linearGradient>
</defs>`;

/** A group that rises and fades in `delay` seconds after its slide starts. */
const rise = (t: number, delay: number, body: string, dy = 22, dur = 0.5) => {
  const p = ease((t - delay) / dur);
  return p <= 0 ? '' : `<g opacity="${p}" transform="translate(0 ${(1 - p) * dy})">${body}</g>`;
};
const text = (s: string, x: number, y: number, size: number, o: { fill?: string; weight?: number; anchor?: string; spacing?: number } = {}) =>
  `<text x="${x}" y="${y}" font-family="${FONT}" font-size="${size}" font-weight="${o.weight ?? 600}" fill="${o.fill ?? INK}" text-anchor="${o.anchor ?? 'start'}" letter-spacing="${o.spacing ?? 0}">${esc(s)}</text>`;

// The three tools of the start screen: label, colour and a small icon each.
const ICONS = [
  (cx: number, cy: number, c: string) => `<circle cx="${cx}" cy="${cy}" r="13" fill="none" stroke="${c}" stroke-width="2.5"/><circle cx="${cx}" cy="${cy}" r="6.5" fill="none" stroke="${c}" stroke-width="2.5"/><circle cx="${cx}" cy="${cy}" r="1.8" fill="${c}"/>`,
  (cx: number, cy: number, c: string) =>
    `<circle cx="${cx}" cy="${cy}" r="3" fill="${c}"/><path d="M ${cx - 7} ${cy - 7} a 10 10 0 0 0 0 14 M ${cx + 7} ${cy - 7} a 10 10 0 0 1 0 14 M ${cx - 12.5} ${cy - 12.5} a 17.7 17.7 0 0 0 0 25 M ${cx + 12.5} ${cy - 12.5} a 17.7 17.7 0 0 1 0 25" fill="none" stroke="${c}" stroke-width="2.5" stroke-linecap="round"/>`,
  (cx: number, cy: number, c: string) =>
    `<path d="M ${cx - 12} ${cy - 13} v 26 h 25" fill="none" stroke="${c}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M ${cx - 4} ${cy + 6} v -7 M ${cx + 3} ${cy + 6} v -13 M ${cx + 10} ${cy + 6} v -9" stroke="${c}" stroke-width="3" stroke-linecap="round"/>`,
];
const TOOLS = [
  { label: 'EV+ SCANNER', color: GREEN },
  { label: 'LIVE PULSE', color: PURPLE },
  { label: 'YOUR EDGE', color: AMBER },
];

function card(i: number, title: string, y: number, glow: number): string {
  const { label, color } = TOOLS[i]!;
  const x = 56;
  const w = S - 112;
  const h = 112;
  return `<g>
    <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="20" fill="url(#card)" stroke="${color}" stroke-opacity="${0.28 + 0.55 * glow}" stroke-width="${1.5 + 1.5 * glow}"/>
    <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="20" fill="${color}" opacity="${0.04 + 0.1 * glow}"/>
    <circle cx="${x + 62}" cy="${y + h / 2}" r="31" fill="${color}" opacity="0.12"/><circle cx="${x + 62}" cy="${y + h / 2}" r="31" fill="none" stroke="${color}" stroke-opacity="0.45" stroke-width="1.5"/>
    ${ICONS[i]!(x + 62, y + h / 2, color)}
    ${text(label, x + 116, y + 46, 15, { fill: color, weight: 600, spacing: 3 })}
    ${text(title, x + 116, y + 80, 26, { weight: 600 })}
    <path d="M ${x + w - 52} ${y + h / 2 + 8} l 15 -15 m -11 0 h 11 v 11" fill="none" stroke="${MUTED}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
  </g>`;
}

type Slide = { seconds: number; draw: (t: number, l: Lang) => string };

const slides: Slide[] = [
  {
    // 1 · The product's splash: METRIKA Intelligence 4.0.
    seconds: 2.6,
    draw: (t, l) =>
      rise(t, 0, `<text x="${S / 2}" y="316" text-anchor="middle" font-family="${FONT}" font-size="56" font-weight="600"><tspan fill="${GREEN}">METRIKA</tspan><tspan fill="${PURPLE}" dx="10">Intelligence</tspan></text>`) +
      rise(t, 0.3, `<text x="${S / 2}" y="398" text-anchor="middle" font-family="${FONT}" font-size="68" font-weight="600" fill="url(#gp)">4.0</text>`) +
      (() => {
        const p = ease((t - 0.6) / 0.6);
        return p <= 0 ? '' : `<rect x="${S / 2 - 130 * p}" y="446" width="${260 * p}" height="2" fill="url(#gp)" opacity="0.8"/>`;
      })() +
      rise(t, 0.9, text(T[l].tagline, S / 2, 500, 17, { fill: MUTED, weight: 500, anchor: 'middle', spacing: 5 }), 12),
  },
  {
    // 2 · Its start screen: the question and the three tools, as in the product.
    seconds: 5.2,
    draw: (t, l) => {
      const pill = `<rect x="56" y="62" width="336" height="40" rx="20" fill="${PURPLE}" fill-opacity="0.1" stroke="${PURPLE}" stroke-opacity="0.45" stroke-width="1.3"/>
        <circle cx="80" cy="82" r="5" fill="${GREEN}" opacity="${0.55 + 0.45 * Math.abs(Math.sin(t * 3))}"/>
        ${text('INTELLIGENCE 4.0 · LIVE DATA', 96, 87.5, 14.5, { fill: '#C4B5FD', weight: 600, spacing: 2.6 })}`;
      // Around second 3.2 the first tool lights up, as if it was tapped.
      const tap = clamp(1 - Math.abs(t - 3.6) / 0.7);
      return (
        rise(t, 0, pill, 14) +
        rise(t, 0.2, text(T[l].headline, 56, 168, l === 'es' ? 44 : 40, { weight: 600 })) +
        rise(t, 0.45, text(T[l].sub[0], 56, 212, 20, { fill: MUTED, weight: 400 }) + text(T[l].sub[1], 56, 240, 20, { fill: MUTED, weight: 400 }), 14) +
        T[l].cards.map((title, i) => rise(t, 0.9 + i * 0.35, card(i, title, 284 + i * 132, i === 0 ? ease(tap) : 0), 30)).join('')
      );
    },
  },
  {
    // 3 · What to do now: the button under the clip.
    seconds: 3.2,
    draw: (t, l) => {
      const p = ease((t - 0.7) / 0.5);
      const pulse = 1 + 0.03 * Math.sin(t * 6);
      const bw = 400 * pulse;
      const bh = 88 * pulse;
      const by = 440;
      return (
        rise(t, 0, text(T[l].cta[0], S / 2, 270, 44, { anchor: 'middle', weight: 600 })) +
        rise(t, 0.25, `<text x="${S / 2}" y="328" text-anchor="middle" font-family="${FONT}" font-size="44" font-weight="600" fill="url(#gp)">${esc(T[l].cta[1])}</text>`) +
        (p > 0
          ? `<g opacity="${p}">
               <rect x="${(S - bw) / 2}" y="${by - bh / 2}" width="${bw}" height="${bh}" rx="${bh / 2}" fill="url(#gp)"/>
               ${text(T[l].button, S / 2, by + 11, 30, { anchor: 'middle', fill: '#07090C', weight: 600, spacing: 2 })}
             </g>`
          : '') +
        rise(t, 1.1, text('metrika.tips', S / 2, 540, 24, { fill: MUTED, weight: 500, anchor: 'middle', spacing: 1 }), 10)
      );
    },
  },
];

const total = slides.reduce((s, x) => s + x.seconds, 0);

/** One frame: the slide playing at `time`, fading out in its last moments, plus the progress line. */
function frame(time: number, l: Lang): string {
  let start = 0;
  let i = 0;
  while (i < slides.length - 1 && time >= start + slides[i]!.seconds) start += slides[i++]!.seconds;
  const s = slides[i]!;
  const t = time - start;
  const out = clamp((s.seconds - t) / 0.25);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}" viewBox="0 0 ${S} ${S}">${DEFS}
    <image href="${BG}" width="${S}" height="${S}"/>
    <g opacity="${out}">${s.draw(t, l)}</g>
    <rect x="0" y="${S - 5}" width="${S}" height="5" fill="#FFFFFF" opacity="0.06"/>
    <rect x="0" y="${S - 5}" width="${S * (time / total)}" height="5" fill="url(#gp)"/>
  </svg>`;
}

const media = root('media');
mkdirSync(media, { recursive: true });
const FILES: Record<Lang, string> = { es: 'metrika-ai-es', en: 'metrika-ai' };

if (process.argv[2] === 'stills') {
  const dir = `${media}/stills`;
  mkdirSync(dir, { recursive: true });
  for (const l of ['es', 'en'] as const) {
    let start = 0;
    slides.forEach((s, i) => {
      writeFileSync(`${dir}/ai-${l}-${i + 1}.png`, render(frame(start + s.seconds - 0.5, l)));
      start += s.seconds;
    });
  }
  console.log(`stills in ${dir}`);
} else {
  for (const l of ['es', 'en'] as const) {
    const dir = `${media}/.frames-ai`;
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const n = Math.round(total * FPS);
    for (let f = 0; f < n; f++) writeFileSync(`${dir}/${String(f).padStart(4, '0')}.png`, render(frame(f / FPS, l)));
    // Telegram plays a silent MP4 as a looping animation.
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', `${dir}/%04d.png`, '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-movflags', '+faststart', `${media}/${FILES[l]}.mp4`]);
    rmSync(dir, { recursive: true, force: true });
    console.log(`${n} frames, ${total.toFixed(1)} s → ${media}/${FILES[l]}.mp4`);
  }
}
