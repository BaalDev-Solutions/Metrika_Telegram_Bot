# Roadmap

What is left to do, in order. Updated 2026-12-07.

## Where we are

- The bot runs on Render (Frankfurt, Starter, 1 GB disk at `/var/data`), deployed from `main` on every push.
- Service: `Metrika_Telegram_Bot`, https://metrika-telegram-bot.onrender.com (`/healthz`).
- Real Kunfupay payments, test mode off, new empty database.
- It still runs as the test bot `@test_agent12312399_bot`.

## Phase 1 — launch on Render with SQLite

Required:
- [ ] Production bot in BotFather, following README → "Create the bot (BotFather)": name, username, picture and the intro clip `media/bot-intro.gif` by hand (description and bio set themselves); set `TELEGRAM_BOT_TOKEN` in Render. Buyers return to the running bot after paying: the bot sends Kunfupay its own link with each checkout, no setting needed.
- [ ] New Kunfupay API key in Render; delete the old one (it was shared in a chat). Owner's decision 2026-12-07: keep the current key for the moment.
- [ ] `EXPORT_TOKEN` in Render, the same value as in the local `.env`, for the daily ticket review (`pnpm tickets`) and the member import.
- [ ] Run the service on the Einstein bot: disconnect Telegram in ManyChat, new token with `/revoke` in BotFather, token in Render.
- [ ] Import the Einstein bot's 57,874 ManyChat members (`pnpm import:members --bot <einstein username>`), silently: no language, nothing sent. Each member keeps the bot they started (`subscribers.bot`).
- [ ] Activate the imported members with `/activate`, wave by wave (built: the owner's promo with the Spanish clip and two buttons, then 3 picks, the same for each group of the wave). First the 2,790 seen in the last 30 days; wait 24 h and check blocks and /stop before the next wave. Legal texts first is the owner's call.
- [ ] Legal texts: terms, privacy, 18+, responsible gambling; link them from the welcome and `/help`.
- [ ] One full run on Render: `/start`, pick, result, a real purchase, `/admin`.
- [ ] Confirm the Kunfupay webhook with that first real payment (registered; the dashboard's test button delivered nothing). Polling covers it meanwhile.

Advised:
- [ ] Count taps on links: point a metrika.tips subdomain (for example `go.metrika.tips`) at the bot (Norman, DNS; then a custom domain in Render) and set `LINK_BASE_URL` to it. Built and off until then.
- [ ] A bigger Render instance before tens of thousands of members are active (Starter has 512 MB and half a CPU; Standard has 2 GB and one CPU). Owner's decision: it costs more.
- [ ] Automatic copy of the database off Render every few hours.
- [ ] Render failure notifications to email or Slack.
- [ ] Make the GitHub repository private: it is public (checked 2026-12-07). No secrets are in its history.

## Phase 2 — data in Metrika's Supabase

- [ ] Norman: own schema (`telegram_bot`) and a dedicated database user. The bot cannot touch Metrika's data; Metrika can read the bot's (read only, not exposed in the public API).
- [ ] Rewrite the data layer (`src/db`) for Postgres and re-test everything.
- [ ] Copy the live data across with the bot stopped for a few minutes.
- [ ] Remove the Render disk.

## Phase 3 — agent team (with Norman)

Objective (owner, 2026-12-07): the sales agent is trained to choose, for each member, the best action to move them forward in the funnel (the 10 stages, README → Funnel stages). Its training data is recorded from now on: each push with the member's stage, each stage change per member.

Blueprint: https://claude.ai/artifact/5Nofx7ht8Ky9WSdxHeSEFU (tab "Sales agent" for the per-member seller, tab "Agent team" for the whole team, harness, tools, rules and costs)

- [ ] Team of five narrow agents on one affordable model: Sales, Retention, Creative, Analyst, Support. Models propose, code checks, only code reaches members.
- [ ] One harness for all of them: a runner, an agent definition, a versioned brief, a fixed answer form, a validator, a run log and a daily spend cap.

- [ ] A model writes a playbook per member (product, price step, timing, frequency); the current sales code executes it. One call per member per night, no tools, no loop.
- [ ] Starts in shadow mode: playbooks are logged, the rules keep acting.
- [ ] Goes live only against a control group (20% on today's rules), measured on revenue per member over 90 days.
- [ ] Hard stops stay in code: no extra offers during a losing run, weekly offer cap, no selling on signs of a gambling problem.
- [ ] Needs first: bot data in Supabase (Phase 2), privacy text with profiling and opt-out, an AI key with a daily budget.

## Waiting on Norman (Metrika)

- [ ] Affiliate links for the operators (none of the 89 has one, so the operator button earns nothing).
- [ ] Metrika webhook secret (`METRIKA_WEBHOOK_SECRET`), so picks and results are pushed instead of polled.
- [ ] Pick cards: market names and the "RESULT" label come in Spanish for English members.

## Later, once the bot is optimised

- [ ] Act by funnel stage. Done: the sale only for members who bet, and a push to bet for watchers. Missing: actions of their own for stage 2 (keeps betting), 9 (super buyer) and 10 (super disappointed), and stage-aware win-back and recap.
- [ ] Engagement levels (Hot, Warm, …) are worked out member by member for the daily report: about 1 s with 45,000 members today, and it grows with each member's history. Move it to SQL like the funnel.

- [ ] Several bots at once from one service. Every member already carries the bot they started (`subscribers.bot`); still to do: one poller per token, the member key per bot (one person can start two bots), and each pick, result and payment sent through the member's own bot.

- [ ] Public results channel (built, off: set `CHANNEL_ID` and restart).
- [ ] Sales logic that uses each member's engagement score.
- [ ] Support answers drafted by Claude: disabled for the moment (owner's decision, 2026-12-06). Owners answer tickets by hand. To turn on: `SUPPORT_AI_DRAFTS=true` and `ANTHROPIC_API_KEY`.
- [ ] Standardise the countries members type (stored as free text in `subscribers.country`) and use them to show the operators available in each country.
- [ ] Italian and French (the bot answers them in English today).
- [ ] `/stats` with the full list of picks, if wanted.

## Open decisions

- Who answers single tickets. Members write them with `/support`; the owners review them every day with `pnpm tickets` to find problems (decided 2026-12-07).
- Whether to keep the 1-day pass.
- Marketing copy and tactics: the owner writes these himself.

## Standing rules

- We cannot lie about losses, but we show the best version of reality.
- Losses are posted before winners; a loss is never the last message (it waits up to 6 hours).
- Streak: the best run, 20 results at most; under 66% with three losses in a row it restarts.
- No refunds: the guarantee is another pick.
- Premium is offered only in `/subscription`.
- Every pick uses the image Metrika sends.
- Picks by group (since 2026-12-07, replaces the random share per member): members are split by priority into groups of 5,000; everyone in a group gets the same 2 picks of a batch, groups differ, and later groups get later kickoffs (`PICKS_PER_BATCH`, `GROUP_SIZE`). The batch stays spread, between groups. `/groups` shows each group's record.
- Code before AI: AI generation is expensive and unpredictable, so anything that repeats the same way (images, messages, stakes, prices, timing) is written as code. A model is called only where the input is open-ended, today the support answers, and always as a draft a person approves.
- Free picks are rationed for members without Premium: none while a paid pick of theirs is pending, none while any pick is still open, three open at most (`FREE_PICKS_MAX_OPEN`, `FREE_PICKS_WAIT_FOR_RESULTS`).
