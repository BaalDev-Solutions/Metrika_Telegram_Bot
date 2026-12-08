# Metrika Publisher (prototype)

Telegram bot that publishes Metrika picks, replies with results and tracks the streak.
Prototype for testing the logic as a client; see the blueprint for the full design.

## Run

```bash
pnpm install
cp .env.example .env   # set TELEGRAM_BOT_TOKEN
pnpm start             # long polling, SQLite in data/publisher.db
```

## Modules

| Folder | Module | Role |
| --- | --- | --- |
| `src/telegram` | Telegram | Commands, message templates, the `Sender` that talks to the Bot API |
| `src/engine` | Prediction engine | `PredictionEngine` interface; `MockEngine` (local) and `MetrikaEngine` (API, paths to confirm) |
| `src/core` | Rules | Pick selection, streak/stats, publishing, results, summary |
| `src/db` | Database | SQLite schema (`node:sqlite`) and repository |

Telegram and the engine are swappable: the core only knows the `Sender` and `PredictionEngine` interfaces.

## Testing the flow in Telegram (ENGINE=mock)

1. `/start` → pick a language → you are subscribed.
2. `/batch` → generates a mock batch and publishes the top 3 (odds ≥ 1.40, highest confidence, random tie-break).
3. `/open` → each open pick with ✅ / ✖️ / 🔵 buttons. Tapping one replies to the original post.
4. After more than 3 wins in a row the summary is posted automatically. `/summary` forces it.
5. `/stats`, `/subscription`, `/stop`, `/help`.

Admin commands are open to everyone while `ADMIN_IDS` is empty.

## Rules (from `.env`)

- `MIN_ODDS=1.40` inclusive, `PICKS_PER_BATCH=2`, picks starting within 30 minutes are skipped.
- Record = wins/(wins+losses); draws excluded; a draw does not break the win run, a loss resets it.
- Streak shown to members: the best run ending at the newest result, 20 results at most; under 66% with three losses in a row it restarts (`streakWindow` in `src/core/stats.ts`). `/stats` also shows the record of all picks.
- Summary when the win run ≥ `SUMMARY_MIN_RUN` (4), listing the streak, once per window.

## Admin

Set `ADMIN_IDS` in `.env` (comma-separated Telegram user ids). Only those users can use:

- `/admin` — dashboard: overview (subscribers, paying users, revenue), Premium, sales, picks, funnel, health, controls
- `/users`, `/user <id|@username>` — accounts and full profiles
- `/grant <user> <days>`, `/block <user>`, `/unblock <user>`, `/broadcast <text>` (asks to confirm)
- Controls: pause/resume automatic sales and new picks

Money is always shown as real vs test (simulated payments).

## Growth and retention

- **Welcome**: right after choosing a language a newcomer gets Metrika's real record, what the free service gives and the best open pick (no wait for the next batch). Members back after `/stop` get a "welcome back" and a pick too.
- **Languages** (`src/core/i18n.ts`): English and Spanish. Members who choose Español get messages, buttons, the command menu, our images and Metrika's Spanish analysis and card. Texts are written side by side as `tx(lang, english, spanish)`. Other languages on the keyboard are served in English for now.
- **Public results channel**: set `CHANNEL_ID` (and add the bot as an admin of the channel) and every free pick is posted there with a "Get the picks free" button to the bot (`?start=channel`, counted as the source), then its result as a reply. Premium extras and paid picks never go to the channel. `CHANNEL_LANG` is `en` or `es`.
- **Invites**: `REFERRALS_PER_GIFT` friends (3) who join with a member's link = 1 free STAKE 10.
- **Weekly recap** (`src/core/retention.ts`): Mondays from 09:00 UTC, members with a good week (3+ settled picks, more wins than losses) get their week as an image with share buttons. `/recap` shows it on demand. A bad week is never pushed.
- **Win-back**: after 7 days without any action, one message with what the picks we kept sending did meanwhile; once per member, and only when that record is a winning one.
- **Engagement** (`src/core/engagement.ts`): a 0–100 score per member from what they do (votes, "🙌 I won too!", commands, shares, purchases), halving every 7 days, with levels 🔥 hot / 🙂 warm / 🧊 cold / 💤 dormant / 🌱 new. Shown in `/user` and `/admin` → Engagement. It does not change what the bot sends yet.

## Owners

- `/admin` dashboard; **daily report** at 08:00 UTC and an **alert** when a paid pick waits more than 10 minutes to be delivered (`src/core/ops.ts`).
- `/sendpick <user>`, `/grant`, `/revoke`, `/revokeall`, `/block` (survives `/start`), `/unblock`, `/broadcast`, `/tickets`.
- The owners' own accounts (`ADMIN_IDS`) are ignored by the sales tests when they learn.

## Premium subscription

- **Plans** (`src/core/plans.ts`): **Weekly €19.99** and **Monthly €29.99** renew automatically (Kunfupay "Productos por suscripción"); the **1-day pass €9.99** is a one-time payment.
- **/subscription**: if Premium is active it only shows the status (plan, next renewal or end date, days left) with **🔕 Cancel auto-renewal** or **💎 Keep Premium**; no checkout is created just to look. Otherwise it shows the plans. `/stats` also shows a Premium line.
- **Lifecycle** (`src/core/subscriptions.ts`): each paid period extends access to the period end Kunfupay charged for. Payment failed → the member is warned; suspended → Premium stops now; renewal cancelled by the member → Premium stays until the end of the paid period; dispute or refund → Premium stops now and owners are alerted. No refunds are ever offered.
- **Grace**: if a renewal has not arrived at the period end, 48 h of grace; still unpaid → the renewal is cancelled at Kunfupay and Premium stops.
- **Reminders**: the day before a renewal ("renews tomorrow, €29.99") or the end of a plan that does not renew.
- **Owners**: `/revoke <user>` ends Premium and stops the renewal; `/grant <user> <days>` gives free days; `/admin` → Premium shows auto-renewing members, payments paid/failed, cancellations and disputes.
- **Simulation** (`PAYMENTS=simulated`): tapping Weekly/Monthly subscribes at once; `/simsub` lets an owner play Kunfupay for their own subscription (renewal paid, payment failed, suspended, cancelled, dispute, refund).
- **Going live with Kunfupay**: set `KUNFUPAY_API_KEY`, run `pnpm kunfupay:setup` once (creates the product with the two plans, hidden) and paste the printed `KUNFUPAY_SUB_*` ids into `.env`, then `PAYMENTS=kunfupay`. Webhooks need a public URL (`KUNFUPAY_WEBHOOK_SECRET`, route `/webhooks/kunfupay`); until then the bot polls Kunfupay every minute.

## Support

- `/support`: the member picks a topic (opinion, problem, payment, other) and writes one message; a screenshot is fine. `/cancel` stops.
- Each ticket is stored (`support_tickets`) and sent to every owner in `ADMIN_IDS` with **Reply** and **Close** buttons. A screenshot is forwarded too.
- An owner taps Reply and writes the answer: the member receives it in the bot, with a button to write again.
- `/tickets` lists tickets waiting for an answer; `/admin` → Overview shows how many.
- **Support agent (drafts), disabled for now:** it is the bot's only AI call and stays off until `SUPPORT_AI_DRAFTS=true` and `ANTHROPIC_API_KEY` are both set. When on, each ticket also gets a drafted answer (Claude Opus 5.5, `src/core/supportAgent.ts`) sent to the owners with **✅ Send** (as drafted), **✏️ Edit** (copy, change, send) and **✋ I'll answer**. Nothing reaches the member without an owner's tap. The agent uses fixed facts about the bot (built from the catalogue) and the member's own data, never promises refunds, never sells, flags gambling harm, and marks tickets a person should answer. While it is off, tickets reach the owners without a draft and they answer by hand.

### Daily ticket review

Every day the owners read the new tickets with Claude Code, to find problems that repeat.

- `pnpm tickets` downloads the last 24 hours of tickets from the live bot; `pnpm tickets 7` the last 7 days; `pnpm tickets 2026-12-01` since that date.
- It prints them grouped by topic and saves `data/tickets/<date>.json`. That folder is git-ignored: tickets are members' own words.
- Each ticket comes with its topic, status, answer and the member's context: language, join date, paid purchases and Premium. It never includes names, usernames or Telegram ids. Tickets from the owners' own accounts are marked `admin`.
- The bot serves them at `GET /export/tickets`, only with `Authorization: Bearer <EXPORT_TOKEN>`. Without `EXPORT_TOKEN` in Render the route does not exist. The same value goes in the local `.env`; `BOT_URL` changes where it reads from.

## Importing members (ManyChat)

Members who started this same Telegram bot under ManyChat can be added to the bot's database. Only the bot a person started can message them, so this is useful only when the service runs on that bot's token.

- Download the ManyChat export as CSV, outside the repository: it is members' personal data, and the repository is public.
- `pnpm import:members <file.csv> --source einstein --bot <username> --dry-run` checks the file; without `--dry-run` it sends it to the live bot in batches of 2,000.
- `--bot` is the username of the bot the members started. Each member keeps it in `subscribers.bot`, because only that bot can message them. The running bot stamps its own username on everyone who presses Start, once: a member's label never changes, so with several bots running at once each member stays tied to the bot they started.
- Columns used: `telegram_user_id` (required), `first_name`, `last_name`, `username`, `subscribed_at` (becomes the join date), `last_interaction` (last seen).
- Imported members get **no language**, so the bot sends them nothing: no picks, broadcasts, recaps or win-backs. When one presses Start, the bot shows the language choice, then the welcome and a first pick, as for anyone new. Their first Start is logged as `user.joined`; their source stays the import tag.
- Members already in the bot are left untouched, and running it again adds nobody twice.
- The bot accepts it at `POST /import/members`, only with `Authorization: Bearer <EXPORT_TOKEN>`.

### Activating imported members

Imported members stay silent until an owner activates them, wave by wave, with **/activate** (owners only):

- The panel shows how many are waiting, by how recently ManyChat saw them (30 days, 90 days, a year, everyone), how many are already activated, and how many picks can be bet on now. Only members of the bot that is running count: each member keeps the bot they started.
- **👀 Preview** sends you the promo exactly as members get it. A wave starts only after a second tap, runs in the background, and ends with a report: activated, had blocked the bot, not reached.
- Each member gets **the Spanish intro clip with the promo as its caption** (`activationPromo` in `src/telegram/templates.ts`, the owner's text) and two buttons, **🌐 Visita Metrika.tips Gratis** and **🌍 Cambia tu idioma**, then **3 open picks, the same for each group of the wave** (the wave is cut into groups of 5,000 in its own order, most recently active first; each group's picks are chosen for its turn). From then on they are members in Spanish: picks, results and offers like everybody.
- The record lines of the promo come from Metrika's live record when it is sent; the ROI only when positive.
- A wave needs 2 picks that can be bet on, and stops if they run out (run it again after the next batch). Each member is activated once; a restart in the middle never sends anyone the promo twice. Members who blocked the bot are marked and never tried again.
- About 4 messages per member: 2,790 members take about 8 minutes, all 57,874 about 2.5 hours.

## Links to metrika.tips (analytics)

Every link to metrika.tips the bot sends is tagged, so Metrika's analytics count the visits and signups each bot brings, and from which message. Links to bookmakers are never changed. No personal data goes in a link.

| Tag | Value |
| --- | --- |
| `utm_source` | `telegram` |
| `utm_medium` | `bot` |
| `utm_campaign` | the username of the bot that sent it, e.g. `apuestas_deportivass_bot` (set at start from Telegram; tells bots apart) |
| `utm_content` | where in the bot: `activation` (promo button), `pick` (button under a pick), … |

Example: `https://www.metrika.tips/?utm_source=telegram&utm_medium=bot&utm_campaign=apuestas_deportivass_bot&utm_content=activation`

## A newcomer's first minute

1. `/start` → the intro clip with the language buttons.
2. A language is chosen → **the welcome and the first pick, right away**. Nothing stands between a newcomer and a pick.
3. Then the country question, which is optional ("Ahora no"). A reply that is not a country (numbers, a sentence) is not saved as one: the member gets an answer instead.

**When a member writes to the bot** (anything we did not ask for, such as "dame un pronóstico"), the bot does not chat (owner, 2026-12-07). It answers: "Aquí no respondo a mensajes. Si quieres hablar con una IA experta en apuestas deportivas, entra en metrika.tips", with the **Metrika Intelligence clip** and one button, **🚀 IR A METRIKA** (link tagged `chat_reply`). Exactly that message: nothing is added to it. The clip goes at most once a day per member; later messages that day get the short text, at most every 5 minutes. Text in `metrikaReply` (`src/telegram/templates.ts`).

The clip (`media/metrika-ai-es.mp4`, `media/metrika-ai.mp4`; 720 × 720, 11 s) shows the product's own splash and start screen: "METRIKA Intelligence 4.0", "¿Qué analizamos hoy?" with its three tools (EV+ Scanner, Live Pulse, Your Edge), then the button. `pnpm exec tsx scripts/ai-video.ts` renders it again (`stills` for one image per slide).

Welcomes cut short by the older flow (it waited for the country answer) are sent once after a start.

## Button taps

- **Side by side.** Updates of different members are handled at the same time (`@grammyjs/runner`), so one slow answer does not keep everybody waiting; those of one chat stay in order.
- **Loading notice.** A tap that is not finished in half a second shows "⏳ Cargando…" on the member's screen. The answer to a tap skips the sending queue, so it arrives even during a broadcast.
- **One tap at a time.** While a member's tap is being worked on, their other taps are refused with "⏳ Un momento, sigo con tu toque anterior…" and change nothing (for at most a minute).

## Funnel stages

Every member is in one of ten stages (owner's funnel, 2026-12-07; `src/core/funnel.ts`). The stage says what we should be doing with that member, and every sales or retention feature should name the stage it serves.

| Stage | Who | What to do |
| --- | --- | --- |
| 0 · Not activated | Imported, not sent the promo yet | Activate (`/activate`) |
| 1 · Watching | Gets picks, never said they bet | Push them to bet and interact |
| 2 · Places free bets | Tapped **👍 La juego** on a pick | Keep them betting until they win |
| 3 · Free winner | A pick they played won (or they tapped **I won too**) | Push them to buy when they are happy enough |
| 4 · New buyer | One purchase, its pick still open | — |
| 5 · Happy new buyer | One purchase, the paid pick won | Push them to buy again |
| 6 · Disappointed new buyer | One purchase, the paid pick lost | Make them win and trust us again |
| 7 · Happy repeat buyer | Two purchases or more, the last paid pick won | Push them toward higher-priced products |
| 8 · Disappointed repeat buyer | Two purchases or more, the last paid pick lost | Make them win and trust us again |
| 9 · Super buyer | Pays for Premium, or 3+ purchases | Loyal customer: take care of him |
| 10 · Super disappointed | Two purchases or more, the last two paid picks lost | Free picks to win him back, other services |

- Worked out from what the bot already records (taps, results, purchases, paid Premium), for every member in one pass, every 10 minutes and whenever `/funnel` is opened. With 57,872 members it takes about 0.1 s.
- **`/funnel`** (owners): members in each stage, how many are not activated, how many left (and how many of those were buyers: lost clients), and today's moves between stages (for example `2→3`). The daily report carries a one-line summary. `/user` shows each member's stage.
- Moves are counted per day (`funnel_moves`), so the funnel can be followed over time. A member's first placement is not a move.
- **`/activity [hours]`** (owners): how many members did anything in the last hours (default 24), and how many used each button, each command, or wrote. It counts members, not taps. Taps on links (Metrika, bookmakers) are not there: Telegram does not tell a bot about them; Metrika's analytics has them under the campaign named after the bot's username.
- A purchase is a paid one-off product or a paid Premium period; Premium granted by an owner is not. The thresholds are in `stageOf`.
- **Acting by stage, so far** (`SELL_TO_BETTORS_ONLY`, default on): the sale after 3 wins in a row goes only to members who have shown they bet (the free winner, stage 3). A member who only watches gets one push to bet instead: their run and "Did you play them?" with **✅ Sí, los jugué** / **👀 Todavía no**, at most once every 3 days. "Yes" makes them a free winner and starts the sale if the run still holds; "Not yet" tells them to tap **👍 La juego** next time. The other stages still follow the older rules (see the table of actions in the blueprint).
- **What the sales agent learns from.** The agent's job is to choose, for each member, the action most likely to move them to the next stage. So the bot records both sides from now on: every push carries the member's stage at that moment (`stage` in each `sent.*` event), and every move inside the funnel is logged per member with its time (`funnel.moved`, from and to).

## Following the bot from outside Telegram (owner API)

The bot's database is on the host's disk and only the bot can read it, so it answers the owners' questions itself. Every route needs `Authorization: Bearer <EXPORT_TOKEN>` (the same key as the ticket review and the member import), and `pnpm bot …` calls them from a laptop or from Claude Code:

| Command | Shows |
| --- | --- |
| `pnpm bot funnel` | Members in each funnel stage, who left, today's moves |
| `pnpm bot activity [hours]` | Who interacted, and with which buttons, links and commands |
| `pnpm bot groups` | Size and record of each group |
| `pnpm bot wave` | A running activation wave, who is still waiting, open picks |
| `pnpm bot overview` | Members, picks, revenue, Premium, the pause switches |
| `pnpm bot system [hours]` | Every wave and broadcast: how many, how long, what failed |
| `pnpm bot pause sales\|picks`, `pnpm bot resume sales\|picks` | The same switches as `/admin` → Controls |

- `--json` prints the raw answer, to build analytics on.
- **Numbers only**: no names, usernames or Telegram ids leave the bot.
- **Nothing here messages a member.** Starting a wave or a broadcast stays in Telegram, in an owner's hands.

### What the bot records (the data for analytics)

Everything is an event with its time, in `events`:

- **What members do**: every button tap (`user.tap`), command (`user.command`), message (`user.message`), "La juego / Paso" (`pick.vote`), "I won too", and, with `LINK_BASE_URL`, every tap on a link button (`link.click`).
- **What the bot does to them**: every pick, result, offer, summary and push (`sent.*`), each with the member's funnel stage at that moment; failed sends with their reason (`send.failed`).
- **How members move**: each change of funnel stage (`funnel.moved`), and the daily totals (`funnel_moves`).
- **How the system performs**: each wave (`system.wave`) and each broadcast of picks or results (`system.broadcast`) with members, messages, failures and seconds.

### Counting taps on links (`LINK_BASE_URL`)

Telegram tells a bot about taps on its own buttons, never about links. With `LINK_BASE_URL` set to the bot's public address, links to metrika.tips go through `GET /go`, which records the tap for that member and sends them straight on. A tap on a pick's bookmaker button then also counts as a bet (funnel stage 2). Payment and share links are never changed, and a link nobody signed goes nowhere. Off by default: members see this address when they tap, so it is best set to a metrika.tips subdomain pointed at the bot.

## Groups

Picks go out **by group** (owner's decision, 2026-12-07; `GROUP_SIZE`, default 5,000; 0 = a different set per member, as before).

- **Who is in each group.** Active members are ordered by priority (Premium, then buyers, then the most recently active) and cut every 5,000. Group 1 is sent first. The groups are made again when each new batch arrives (`Repo.regroup`), so a member who buys or becomes active moves up. A member who joined since has no group until the next batch.
- **What each group gets.** Everyone in a group gets the same `PICKS_PER_BATCH` picks of a batch. Each group starts one pick further in the batch (by kickoff), so groups differ and the batch is spread. Premium members get every pick, whatever their group.
- **Later groups, later kickoffs.** The bot works out when each group's turn ends (messages ahead of it at 25 a second) and gives it picks that still leave 30 minutes to bet after that. Measured with 57,872 members and picks kicking off 50 min to 5 h away: 12 groups, the last one ends at +80 min, and every group has at least 30 minutes for both of its picks.
- **Stable.** A group's picks are stored the first time (`group_picks`): a member served later (catch-up, restart) gets the same ones, and if one has started by then, the next in the group's order.
- **Record.** `/groups` (owners) shows each group's members and the record of the picks it was given in the last 7 days. Each member still has their own record (they join on different days and skip picks), and sales still act on the member's own wins.
- **A group wins or loses together**, so a winning run starts sales for a whole group at once.

## Sending to many members

Telegram lets a bot send about 30 messages a second in all, and one a second to the same chat. Everything about big sends follows from that:

- **Speed.** The bot sends 25 messages a second and serves 25 members at the same time (`src/core/pool.ts`); one member at a time would take about 3 seconds each. A batch of 2 picks for 50,000 members takes about 70 minutes, and so do its results. The activation (4 messages each) takes about 2.5 hours for 57,872.
- **Order.** In a broadcast Premium members go first, then group by group (see Groups): whoever is last has the least time to bet, so later groups get picks that start later.
- **Never a pick that has started.** Each pick is checked again right before it is sent; one that has kicked off is skipped. The activation only uses picks at least 30 minutes from kickoff.
- **Never twice.** Broadcasts run one at a time (a second call waits and looks again), each send is checked against what already arrived, and pick sends to one member are serialised, so the 3-open-picks rule holds whatever runs at once.
- **Light on the machine.** Deliveries are indexed, compiled queries are reused, and members who cannot get a free pick now are left out in SQL. Measured with 57,872 members: the every-minute catch-up takes about 0.25 s, a new batch about 1.4 s, the broadcast list 19 MB.
- **Starting stays fast.** Per-member command menus are refreshed only when the menu changes, in the background.

## METRIKA picks feed (ENGINE=metrika)

1. In `https://www.metrika.tips/admin?tab=api-integrations` → **Metrika Telegram Bot** → **Credentials** → **Generate token**.
2. Put it in `.env` as `METRIKA_API_TOKEN=mka_...` and set `ENGINE=metrika`.
3. Optional webhooks: register `https://<public-host>/webhooks/metrika`, copy its signing secret to
   `METRIKA_WEBHOOK_SECRET`, and press **Test HMAC ping**. Without it the bot polls every 5 minutes.

The bot uses `batches/latest` (with ETag), `picks/{id}`, `card.png`, `ticket.png` and `operators`;
it never publishes a pick after its `expiresAt`.

## Not in the prototype yet

Combos (Superbets) and 👍/👎 follow buttons from the feed; per-user languages.

```bash
pnpm typecheck && pnpm test
```

## Create the bot (BotFather)

What a visitor sees before pressing Start decides whether they start. A new bot needs all of this.

1. In Telegram open **@BotFather**, send `/newbot`, choose the name (`Metrika Tips`) and the username.
2. Save the token it gives as `TELEGRAM_BOT_TOKEN` (in Render for production, in `.env` locally). Never paste it in a chat or commit it.
3. Start the bot once. At every start it sets by itself, in English and in Spanish:
   - the **description** (the text in the empty chat, above the Start button),
   - the **bio** (the line on the bot's profile and in shared links),
   - the **command menu**.

   The texts live in `src/telegram/templates.ts` (`botDescription`, `botShortDescription`, `commandMenu`). Change them there, never in BotFather: the bot overwrites BotFather's text at the next start.
4. By hand in BotFather (`/mybots` → the bot → **Edit Bot**), because the bot cannot set these:
   - **Edit Botpic**: `media/bot-avatar.png` (640 × 640, the white mark on brand green, safe inside Telegram's circle; `pnpm exec tsx scripts/bot-avatar.ts` renders it again).
   - The intro clip is **not** set here: BotFather refuses it as the description picture. The bot plays it instead on a member's first `/start`, as a muted loop with the language buttons under it (`media/bot-intro.mp4`); later `/start`s get the text only.
5. Check it from an account that has never opened the bot: the description screen only shows in an empty chat.

### Current profile

Every figure below is a public claim: keep it only while Metrika can prove it.

Sources (owner, 2026-12-07): the +20% yield matches the ROI in Metrika's live record; the 8,000+ bets are tests run on Metrika, recorded in the metrika.tips database.

**Bio** (limit 120 characters)

| | |
| --- | --- |
| ES | 🤖 La IA que gana a las casas · 📈 Yield +20% · 🎁 Picks gratis cada día · 💰 Empieza a ganar hoy |
| EN | 🤖 The AI that beats the bookies · 📈 Yield +20% · 🎁 Free picks every day · 💰 Start winning today |

**Description** (limit 512 characters)

```
🤖 Metrika es una IA de vanguardia entrenada con los datos deportivos más actualizados del mundo.

📈 Yield demostrado superior al 20% en decenas de mercados.
🎓 Creada por investigadores de física de universidades de primer nivel.

Aquí recibes apuestas rentables y fáciles de seguir, cada día.

👇 Pulsa INICIAR y recibe tu primer pick.
```

```
🤖 Metrika is a frontier AI trained on the most up-to-date sports data in the world.

📈 Proven yield above 20% across dozens of markets.
🎓 Built by physics researchers from top universities.

Here you get profitable, easy-to-follow bets every day.

👇 Press START and get your first pick.
```

**Intro clip** (`media/bot-intro.gif` 640 × 360, `media/bot-intro.mp4` 960 × 540; 12 s, English)

1. Metrika Tips logo · "Artificial intelligence for sports betting"
2. THE AI THAT BEATS THE BOOKIES
3. BUILT BY THE BEST RESEARCHERS
4. +20% VERIFIED YIELD · across 8,000+ bets
5. YOUR FIRST PICK FREE · START button

It plays on a member's first `/start`, with the language buttons under it (BotFather refuses it as the description picture). One clip for everyone, in English. To change it: edit prototype C in `scripts/intro-prototypes.ts`, run `pnpm exec tsx scripts/intro-prototypes.ts C en`, copy `media/prototypes/proto-C-en.*` over `media/bot-intro.*`, commit and deploy: each bot uploads it again by itself. Without `en` it renders the Spanish version. `media/bot-intro-preview.html` shows the clip inside a mock-up of the screen.

The welcome can also open with a video with sound: drop `assets/intro-es.mp4` and `assets/intro-en.mp4` (or one `assets/intro.mp4`) and it is sent before the welcome text.

## Deploy (Render)

`render.yaml` describes the service: one always-on web service in Frankfurt with a small disk for the database file.

1. In Render: **New → Blueprint**, pick this repository.
2. Fill in the secrets it asks for (Telegram token, Metrika token, Kunfupay key and ids). They are never stored in the repository.
3. After the first deploy, register the service's address in Kunfupay and Metrika as the webhook URL: `https://<service>.onrender.com/webhooks/kunfupay` and `/webhooks/metrika`.

Only one copy of the bot may run at a time (Telegram long polling). `GET /healthz` is the health check.
