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
