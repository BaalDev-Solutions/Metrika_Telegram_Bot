# Metrika image design system

Every image the bot sends is built from `src/images/brand.ts`. The design agent works
inside these rules: it chooses, it does not invent. This keeps all images consistent.

## Fixed (never changes)

| Element | Rule |
| --- | --- |
| Canvas | `card` 1200 × 675 (16:9) for products and picks · `banner` 1200 × 504 (~2.4:1) for streaks and announcements |
| Background | Dark radial green glow (`bgCenter` → `bgEdge`) |
| Frame | 4 px border, 36 px corners, 24 px from the edge |
| Logo | Top-left: green "M" tile + METRIKA**TIPS** |
| Tag | Top-right, uppercase, letter-spaced (e.g. PREMIUM PICK) |
| Font | Helvetica Neue / Arial, weights 500, 700, 800, 900 |
| Type scale | hero 190 · title 96 · subtitle 34 · chip 34 · label 24 |
| Chips | 76 px pills, centred row; one filled green chip at most (the price or the key number) |

## Colours and meaning

| Token | Use |
| --- | --- |
| `gold` | Paid / premium products (border, hero text, tag) |
| `green` | Free picks, brand, call to action, wins |
| `loss` (red) | ✖️ results only |
| `draw` (blue) | 🔵 results only |
| `ink` / `inkMuted` | Text / secondary text |

No other colours, gradients, shadows or fonts.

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

Our own templates (`src/images/brand.ts`) still use the older palette and a drawn "M" tile;
moving them to these files and colours is a separate change.
