/**
 * Renders the bot's profile picture for BotFather (Edit Botpic): media/bot-avatar.png, 640 × 640.
 *   pnpm exec tsx scripts/bot-avatar.ts
 * Telegram crops it to a circle, so the white Metrika mark sits well inside it on the brand green.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';

const root = (p: string) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const S = 640;
// The white strokes of the mark, from the brand icon (298 × 298 units; it spans x 26–260, y 76–222).
const icon = readFileSync(root('assets/brand/metrika-icon-square.svg'), 'utf8');
const mark = /<path fill="#FFFFFF" d="([^"]+)"/.exec(icon)![1];
const scale = 400 / 234; // the mark 400 px wide
const tx = S / 2 - 143 * scale;
const ty = S / 2 - 149 * scale;

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}" viewBox="0 0 ${S} ${S}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#2FC796"/><stop offset="100%" stop-color="#1E8F6B"/>
    </linearGradient>
  </defs>
  <rect width="${S}" height="${S}" fill="url(#bg)"/>
  <g transform="translate(${tx} ${ty}) scale(${scale})">
    <g transform="translate(0 298) scale(0.1 -0.1)"><path fill="#FFFFFF" d="${mark}"/></g>
  </g>
</svg>`;

writeFileSync(root('media/bot-avatar.png'), new Resvg(svg).render().asPng());
console.log('media/bot-avatar.png');
