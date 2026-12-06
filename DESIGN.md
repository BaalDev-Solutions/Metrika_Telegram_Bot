# Metrika image design system

Every image the bot sends is built from `src/images/brand.ts`. The design agent works
inside these rules: it chooses, it does not invent. This keeps all images consistent.

## Fixed (never changes)

Style: bold and high-contrast, like sports-betting channel posts. Heavy letters, shaded
fills, hard shadows, one accent per image on a near-black panel.

| Element | Rule |
| --- | --- |
| Canvas | `card` 1200 × 675 (16:9) for products and picks · `banner` 1200 × 504 (~2.4:1) for streaks and announcements |
| Panel | Near-black (`#050706`) with 28 px corners, a hairline border and an accent light along the top edge |
| Glows | Brand green glow top-left, accent glow bottom-right (blurred) |
| Watermark | The isotype's "///." mark, large and faint on the right, in the accent colour |
| Logo | Top-left: official lockup `assets/brand/metrika-tips-logo.png`, 44 px high |
| Tag | Top-right: solid accent pill, black heavy uppercase text |
| Headline | Left-aligned, heavy display face, shaded fill (light → dark), hard black shadow (6, 7). One word or number in the accent shade (`STAKE` white + `10` gold) |
| Subtitle | Inter, 30 px, grey `#A3A3A3` |
| Tiles | Row of stat tiles (small grey label on top, heavy value below). One filled accent tile at most: the price or the key number. A struck usual price only when it was really charged |
| Footer | `METRIKA.TIPS` left · `18+ · PLAY RESPONSIBLY` right |
| Fonts | Display: Archivo Black (`assets/fonts/ArchivoBlack-Regular.ttf`, SIL Open Font License in `OFL-ArchivoBlack.txt`; Metrika's wordmark is drawn in Archivo). Text: Inter (`assets/fonts`) |
| Type scale | hero 132 · title 76 · tile value 38 · subtitle 30 · label 17 |

## Colours and meaning

| Token | Use |
| --- | --- |
| `gold` (shade `#FFF1A8` → `#FBBF24` → `#D97706`) | Paid / premium products, invites |
| `green` (shade `#5BFFB4` → `#00CF78` → `#008F55`) | Free picks, streaks, wins |
| `white` (shade `#FFFFFF` → `#C9CFCC`) | Headline words that are not the accent |
| `fire` (shade `#FFE08A` → `#FF6A1F` → `#B91C1C`) | MEGACUOTA only |
| `loss` red `#EE0B2A` | ✖️ results and struck prices only |
| `draw` grey `#717171` | Draw / void results only |

No other colours or fonts.

## Rules from the owner for sales images

1. **The odds come first.** On every SUPERODDS image the odds are the biggest element on the
   canvas (combined odds when the combo is known, the product's range otherwise), in the
   product's accent shade with a hard shadow. Nothing else may compete with them.
2. **Show a good streak.** When the user's own current run is **3 wins in a row or more**, the
   image shows it in a filled green tile (`STREAK · 4 IN A ROW` with the record, e.g. `7/9`).
   Below 3 the tile is left out: never show a weak streak.
3. **One accent per product.** SAFE SUPERODDS = `gold`, MEGACUOTA = `fire` (orange-red), so the
   two products never look alike. The price stays the one filled accent tile.

Template: `src/images/superoddsCard.ts` (offers and delivered combos).

4. **Languages.** Every template takes `lang` (`en` or `es`): tag, tile labels, taglines and the footer are translated; product names and numbers never change.
5. **Weekly recap** (`src/images/recapCard.ts`, banner): the number of wins is the headline, then record, hit rate, best odds and, from 3 in a row, the best run. Only made for a good week.

## What the design agent may choose

1. **Template**: `product` (offer), and next: `streak`, `winner`, `summary`, `get-ready`.
2. **Accent**: `gold` for paid products, `green` for free content.
3. **Tag** (top-right, ≤ 20 characters) and **subtitle** (≤ 45 characters), from approved copy.
4. **Background image** (later): only from the approved AI background library, under a dark overlay so text stays readable.

## What the design agent may never do

- Type or change a number. Odds, prices, records, streaks and places come from the data.
- Move the logo, change the frame or use colours outside the palette.
- Use an AI-generated image that contains text, numbers, real players or club logos.
- Show more than one primary (filled) chip.

## Adding a template

1. Create `src/images/<name>Card.ts` using `frame()` and `chips()` from `brand.ts`.
2. Take every number as a parameter from the data, never as a literal.
3. Render a sample and check it against this page before using it in the bot.

## Metrika brand (official, from the Metrika codebase)

Copied on 2026-12-06 from `~/Projects/Metrika/betstatspro` (`public/images/`, `assets/brand/`,
`app/globals.css`, `components/ui/metrika-logo.tsx`). Masters supplied by Norman: use the files
as they are, never redraw, trace or re-type the logo.

### Logo files (`assets/brand/`)

| File | What | Use on |
| --- | --- | --- |
| `metrika-tips-logo.png` / `.svg` (1266 × 192) | Isotype + white METRIKA + green TIPS | **Dark backgrounds** (our images) |
| `metrika-tips-logo-dark.png` / `.svg` (5450 × 832) | Isotype + near-black METRIKA + green TIPS | Light backgrounds |
| `metrika-icon.png` (298 × 298, transparent corners), `metrika-icon.svg`, `metrika-icon-square.svg` | Isotype only (green tile, white "///." mark) | Avatars, small spots, favicons |
| `metrika-wordmark.svg` | METRIKA wordmark only, `fill="currentColor"` | When the isotype is shown separately |
| `saira-latin-variable.woff2` | Saira, the lockup font | Reference only |

Lockup rules (Metrika `assets/brand/README.md`): METRIKA in Saira 700, TIPS in Saira 600 in
`#27B086`, TIPS on the same baseline as METRIKA, isotype 104 px with a 28 px gap at that size.
Only the METRIKA ink changes (white `#FFFFFF` on dark, `#0E1315` on light); the green never changes.

### Colours (Metrika app, dark theme; hex converted from its oklch tokens)

| Token | Value | Use |
| --- | --- | --- |
| Brand green (logo, TIPS) | `#27B086` | Logo only |
| `--primary` / `--profit` | `oklch(0.74 0.2 158)` ≈ `#00CF78` | Buttons, wins, key numbers |
| `--loss` / `--destructive` | `oklch(0.6 0.24 25)` ≈ `#EE0B2A` | Losses |
| `--pending` | `oklch(0.85 0.15 90)` ≈ `#F4C947` | Open / pending |
| `--void` | `oklch(0.55 0 0)` ≈ `#717171` | Void |
| `--background` | `#000000` | Page background (pure black) |
| `--card` | ≈ `#1B1B1B` | Surfaces |
| `--popover` / `--secondary` | ≈ `#1F1F1F` | Raised surfaces |
| `--muted` | ≈ `#292929` | Muted fills |
| `--border` | ≈ `#333333` | Borders |
| `--foreground` | ≈ `#F5F5F5` | Text |
| `--muted-foreground` | ≈ `#8F8F8F` | Secondary text |
| `--sidebar` | ≈ `#002208` | Deep green panels |
| Light theme `--primary` | ≈ `#007029` | Green on light backgrounds |

### Type and shape

- UI font: **Inter** (`--font-sans`); numbers/code: **Geist Mono** (`--font-mono`). Logo: Saira (in the files above).
- Corner radius: `--radius` 0.75rem (12 px); sm 8, md 10, lg 12, xl 16.
- Official pick images (card.png, ticket.png, result.png from the feed) are 1200 × 630, black-green
  background, green border for wins, red for losses, logo bottom-right.

Our templates (`src/images/brand.ts`) use these files and colours since 2026-12-06 (bold style).
