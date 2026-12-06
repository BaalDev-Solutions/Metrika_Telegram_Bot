/**
 * Renders the clip shown above the bot's description, before the Start button.
 *   pnpm exec tsx scripts/intro-gif.ts        → media/bot-intro.mp4 and media/bot-intro.gif
 *   pnpm exec tsx scripts/intro-gif.ts stills → one PNG per slide in media/stills (to review the design)
 * BotFather takes 16:9 only (320×180, 640×360 or 960×540) and plays it muted, in a loop.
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

const LOGO = uri(readFileSync(root('assets/brand/metrika-tips-logo.png'))); // 1266 × 192
const MARK =
  'M2468 2220 c-272 -6 -247 7 -347 -186 -38 -73 -121 -224 -184 -336 -165 -291 -507 -918 -507 -930 0 -5 91 -8 234 -6 279 4 258 -6 343 163 31 61 113 211 183 335 70 124 146 261 170 305 23 44 112 207 198 363 85 156 151 286 146 290 -5 4 -111 5 -236 2z M1496 2018 c-7 -13 -92 -167 -189 -343 -96 -176 -240 -439 -319 -585 -80 -146 -153 -280 -162 -297 l-17 -33 218 0 218 0 340 622 c187 342 341 630 343 640 3 17 -10 18 -207 18 -207 0 -211 0 -225 -22z M847 1838 c-16 -26 -580 -1057 -585 -1070 -2 -4 81 -8 185 -8 l188 1 92 172 c51 95 184 339 297 544 112 205 201 375 198 378 -3 3 -85 5 -183 5 -174 0 -179 -1 -192 -22z M2231 1003 c-22 -22 -43 -51 -46 -66 -19 -76 38 -164 112 -174 54 -7 84 1 122 33 62 52 63 150 1 209 -25 24 -41 30 -90 33 -59 4 -61 4 -99 -35z';

// The background never moves: rendered once (its blur is the slow part) and reused in every frame.
const BG = uri(
  render(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <filter id="blur" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="80"/></filter>
    <linearGradient id="mark" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${COLORS.green}" stop-opacity="0.16"/><stop offset="100%" stop-color="${COLORS.green}" stop-opacity="0.01"/>
    </linearGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="${COLORS.bg}"/>
  <circle cx="${W * 0.5}" cy="${H * 1.05}" r="260" fill="${COLORS.green}" opacity="0.22" filter="url(#blur)"/>
  <circle cx="${W * 0.92}" cy="${-20}" r="200" fill="${COLORS.greenDark}" opacity="0.16" filter="url(#blur)"/>
  <g transform="translate(${W - 520}, ${H + 40}) scale(0.24, -0.24)"><path d="${MARK}" fill="url(#mark)"/></g>
</svg>`),
);

const clamp = (x: number) => Math.max(0, Math.min(1, x));
const easeOut = (x: number) => 1 - (1 - clamp(x)) ** 3;
const DEFS = `<defs>
  <linearGradient id="white" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#FFFFFF"/><stop offset="100%" stop-color="#C9CFCC"/></linearGradient>
  <linearGradient id="green" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#5BFFB4"/><stop offset="55%" stop-color="${COLORS.green}"/><stop offset="100%" stop-color="#008F55"/></linearGradient>
</defs>`;

/** A centred line of text that rises and fades in `delay` seconds after its slide starts. */
function line(text: string, y: number, size: number, t: number, delay: number, o: { fill?: string; display?: boolean; spacing?: number } = {}): string {
  const p = easeOut((t - delay) / 0.45);
  if (p <= 0) return '';
  const family = o.display === false ? FONT : FONT_DISPLAY;
  const weight = o.display === false ? 600 : 400;
  return `<text x="${W / 2}" y="${y + (1 - p) * 26}" text-anchor="middle" font-family="${family}" font-weight="${weight}" font-size="${size}" letter-spacing="${o.spacing ?? 0}" fill="${o.fill ?? 'url(#white)'}" opacity="${p}">${text}</text>`;
}

type Slide = { seconds: number; draw: (t: number) => string };

const slides: Slide[] = [
  {
    // 1 · Who is talking: the Metrika logo.
    seconds: 1.8,
    draw: (t) => {
      const p = easeOut(t / 0.6);
      const w = 600 * (0.9 + 0.1 * p);
      const h = (w * 192) / 1266;
      return (
        `<image href="${LOGO}" x="${(W - w) / 2}" y="${H / 2 - h / 2 - 26}" width="${w}" height="${h}" opacity="${p}"/>` +
        line('INTELIGENCIA ARTIFICIAL · APUESTAS DEPORTIVAS', H / 2 + 74, 20, t, 0.45, { display: false, fill: COLORS.inkMuted, spacing: 3 })
      );
    },
  },
  {
    // 2 · The promise.
    seconds: 2.3,
    draw: (t) => line('LA IA QUE GANA', 246, 82, t, 0) + line('A LAS CASAS DE APUESTAS', 334, 56, t, 0.25, { fill: 'url(#green)' }),
  },
  {
    // 3 · Why believe it: who built it.
    seconds: 2.3,
    draw: (t) =>
      line('CREADA POR LOS MEJORES', 240, 52, t, 0) +
      line('INVESTIGADORES', 330, 84, t, 0.25, { fill: 'url(#green)' }) +
      line('FÍSICA · DATOS · IA', 392, 20, t, 0.6, { display: false, fill: COLORS.inkMuted, spacing: 4 }),
  },
  {
    // 4 · The proof: the number counts up, which is what the eye follows.
    seconds: 2.8,
    draw: (t) => {
      const n = Math.round(20 * easeOut(t / 0.9));
      return (
        line(`+${n}%`, 268, 176, t, 0, { fill: 'url(#green)' }) +
        line('YIELD VERIFICADO', 346, 50, t, 0.5) +
        line('EN MÁS DE 8.000 APUESTAS', 396, 24, t, 0.8, { display: false, fill: COLORS.inkMuted, spacing: 3 })
      );
    },
  },
  {
    // 5 · What to do now: the button below the clip.
    seconds: 2.8,
    draw: (t) => {
      const p = easeOut((t - 0.35) / 0.45);
      const pulse = 1 + 0.03 * Math.sin(t * 6);
      const bw = 360 * pulse;
      const bh = 84 * pulse;
      const by = 318;
      const bounce = Math.abs(Math.sin(t * 4.2)) * 12;
      const ay = 440 + bounce;
      return (
        line('TU PRIMER PICK, GRATIS', 222, 58, t, 0) +
        (p > 0
          ? `<g opacity="${p}">
               <rect x="${(W - bw) / 2}" y="${by - bh / 2}" width="${bw}" height="${bh}" rx="${bh / 2}" fill="url(#green)"/>
               <text x="${W / 2}" y="${by + 15}" text-anchor="middle" font-family="${FONT_DISPLAY}" font-size="42" letter-spacing="2" fill="${COLORS.inkOnGreen}">INICIAR</text>
               <path d="M ${W / 2 - 22} ${ay} L ${W / 2} ${ay + 24} L ${W / 2 + 22} ${ay}" fill="none" stroke="${COLORS.green}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>
               <path d="M ${W / 2 - 22} ${ay + 26} L ${W / 2} ${ay + 50} L ${W / 2 + 22} ${ay + 26}" fill="none" stroke="${COLORS.green}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round" opacity="0.45"/>
             </g>`
          : '')
      );
    },
  },
];

const total = slides.reduce((s, x) => s + x.seconds, 0);

/** One frame: the slide playing at `time`, fading out in its last moments, plus the progress line. */
function frame(time: number): string {
  let start = 0;
  let i = 0;
  while (i < slides.length - 1 && time >= start + slides[i].seconds) start += slides[i++].seconds;
  const s = slides[i];
  const t = time - start;
  const out = clamp((s.seconds - t) / 0.22);
  const done = time / total;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${DEFS}
    <image href="${BG}" width="${W}" height="${H}"/>
    <g opacity="${out}">${s.draw(t)}</g>
    <rect x="0" y="${H - 6}" width="${W}" height="6" fill="#FFFFFF" opacity="0.06"/>
    <rect x="0" y="${H - 6}" width="${W * done}" height="6" fill="${COLORS.green}"/>
  </svg>`;
}

const media = root('media');
mkdirSync(media, { recursive: true });

if (process.argv[2] === 'stills') {
  const dir = `${media}/stills`;
  mkdirSync(dir, { recursive: true });
  let start = 0;
  slides.forEach((s, i) => {
    writeFileSync(`${dir}/slide-${i + 1}.png`, render(frame(start + s.seconds - 0.4)));
    start += s.seconds;
  });
  console.log(`stills in ${dir}`);
} else {
  const dir = `${media}/.frames`;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const n = Math.round(total * FPS);
  for (let f = 0; f < n; f++) writeFileSync(`${dir}/${String(f).padStart(4, '0')}.png`, render(frame(f / FPS)));
  const ff = (args: string[]) => execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...args]);
  // Telegram stores "GIFs" as silent MP4, so the MP4 is the sharp one; the GIF is the fallback.
  ff(['-framerate', String(FPS), '-i', `${dir}/%04d.png`, '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-movflags', '+faststart', `${media}/bot-intro.mp4`]);
  ff(['-framerate', String(FPS), '-i', `${dir}/%04d.png`, '-vf', 'fps=15,scale=640:360:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=bayer:bayer_scale=4', '-loop', '0', `${media}/bot-intro.gif`]);
  rmSync(dir, { recursive: true, force: true });
  console.log(`${n} frames, ${total.toFixed(1)} s → ${media}/bot-intro.mp4 and bot-intro.gif`);
}
