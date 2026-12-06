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

- `MIN_ODDS=1.40` inclusive, `PICKS_PER_BATCH=3`, picks starting within 30 minutes are skipped.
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
- **Support agent (drafts):** with `ANTHROPIC_API_KEY` in `.env`, each ticket also gets a drafted answer (Claude Opus 5.5, `src/core/supportAgent.ts`) sent to the owners with **✅ Send** (as drafted), **✏️ Edit** (copy, change, send) and **✋ I'll answer**. Nothing reaches the member without an owner's tap. The agent uses fixed facts about the bot (built from the catalogue) and the member's own data, never promises refunds, never sells, flags gambling harm, and marks tickets a person should answer. Without a key, tickets work as before, without drafts.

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

## Deploy (Render)

`render.yaml` describes the service: one always-on web service in Frankfurt with a small disk for the database file.

1. In Render: **New → Blueprint**, pick this repository.
2. Fill in the secrets it asks for (Telegram token, Metrika token, Kunfupay key and ids). They are never stored in the repository.
3. After the first deploy, register the service's address in Kunfupay and Metrika as the webhook URL: `https://<service>.onrender.com/webhooks/kunfupay` and `/webhooks/metrika`.

Only one copy of the bot may run at a time (Telegram long polling). `GET /healthz` is the health check.
