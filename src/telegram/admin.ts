import { InlineKeyboard, type Bot } from 'grammy';
import { statSync } from 'node:fs';
import type { AdminStats, Money } from '../core/adminStats.js';
import type { Publisher, Sender } from '../core/publisher.js';
import type { SubscriptionManager } from '../core/subscriptions.js';
import { LEVEL_ICON, engagementBoard, type Level } from '../core/engagement.js';
import type { Sales } from '../core/sales.js';
import type { Repo, Subscriber } from '../db/repo.js';
import { getPlan } from '../core/plans.js';
import { getProduct } from '../core/products.js';
import { isOwner } from '../config.js';
import { funnelMessage, refreshFunnel } from '../core/funnel.js';

/**
 * Admin panel: /admin opens one dashboard message; its buttons switch section by editing
 * that same message (the chat stays clean). Only users listed in ADMIN_IDS can use it.
 *
 * Sections: overview, premium, sales, picks, funnel, health, controls.
 * Commands: /grant, /block, /unblock, /broadcast (with confirmation).
 */
export interface AdminDeps {
  repo: Repo;
  stats: AdminStats;
  publisher: Publisher;
  sender: Sender;
  sales: () => Sales;
  subscriptions: () => SubscriptionManager;
  runtime: { engine: string; payments: string; simulation: boolean; dbPath: string; startedAt: number };
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const eur = (v: number) => `€${v.toFixed(2)}`;
/** Real money first; test money only when there is some. */
const money = (m: Money) => `<b>${eur(m.real)}</b>` + (m.test ? ` <i>(+${eur(m.test)} test)</i>` : '');
const pctOf = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '—');
const when = (iso: string) => iso.slice(0, 16).replace('T', ' ');
const who = (u: { id: number; username: string | null; first_name: string | null }) =>
  `#${u.id} ${u.username ? '@' + esc(u.username) : esc(u.first_name ?? '')}`.trim();
const productName = (id: string) => getProduct(id)?.name ?? getPlan(id)?.label.replace(/^/, 'Premium ') ?? id;

type Section = 'overview' | 'premium' | 'sales' | 'picks' | 'funnel' | 'engagement' | 'health' | 'controls';

export type AdminSection = Section;

/** Text and buttons of each dashboard section (also used to check them outside the bot). */
export function adminViews(deps: Pick<AdminDeps, 'repo' | 'stats' | 'runtime'>): (section: Section) => { text: string; kb: InlineKeyboard } {
  const { repo, stats, runtime } = deps;

  const menu = (current: Section) => {
    const b = (label: string, s: Section) => [`${current === s ? '• ' : ''}${label}`, `adm:${s}`] as const;
    const kb = new InlineKeyboard()
      .text(...b('📊 Overview', 'overview'))
      .text(...b('💎 Premium', 'premium'))
      .row()
      .text(...b('💰 Sales', 'sales'))
      .text(...b('🎯 Picks', 'picks'))
      .row()
      .text(...b('🔻 Funnel', 'funnel'))
      .text(...b('🔥 Engagement', 'engagement'))
      .row()
      .text(...b('🩺 Health', 'health'))
      .text(...b('⚙️ Controls', 'controls'))
      .row()
      .text('🔄 Refresh', `adm:${current}`);
    if (current === 'controls') {
      kb.row()
        .text(repo.flag('sales_paused') ? '▶️ Resume sales' : '⏸ Pause sales', 'adm:toggle:sales_paused')
        .text(repo.flag('publishing_paused') ? '▶️ Resume picks' : '⏸ Pause picks', 'adm:toggle:publishing_paused');
    }
    return kb;
  };

  const stamp = () => `<i>Updated ${new Date().toISOString().slice(11, 19)} UTC</i>`;

  const render: Record<Section, () => string> = {
    overview() {
      const o = stats.overview();
      const settled = o.picks.won7d + o.picks.lost7d;
      return [
        '📊 <b>ADMIN · OVERVIEW</b>',
        '',
        '<b>Subscribers</b>',
        `Total: <b>${o.users.total}</b> · receiving picks: <b>${o.users.active}</b>`,
        `No language yet: ${o.users.noLanguage} · blocked/stopped: ${o.users.blocked}`,
        `New: today <b>${o.users.newToday}</b> · 7 days <b>${o.users.new7d}</b>`,
        `Active: 24 h ${o.users.seen24h} · 7 days ${o.users.seen7d}`,
        '',
        '<b>Paying</b>',
        `Premium active: <b>${o.premium.active}</b>` + (o.premium.expiring3d ? ` · ending in 3 days: ${o.premium.expiring3d}` : ''),
        `Paying users (ever): <b>${o.payers.real}</b> · last 30 days: ${o.payers.real30d}` + (o.payers.test ? ` <i>(+${o.payers.test} test)</i>` : ''),
        '',
        '<b>Revenue</b>',
        `Today: ${money(o.revenue.today)}`,
        `7 days: ${money(o.revenue.d7)}`,
        `30 days: ${money(o.revenue.d30)}`,
        `All time: ${money(o.revenue.all)}`,
        '',
        '<b>Picks</b>',
        `Sent today: <b>${o.picks.sentToday}</b> · waiting for result: ${o.picks.open}`,
        `Last 7 days: <b>${o.picks.won7d}W-${o.picks.lost7d}L</b> (${pctOf(o.picks.won7d, settled)})`,
        '',
        `<b>Support</b>: ${repo.countOpenTickets() ? `🆘 <b>${repo.countOpenTickets()}</b> waiting · /tickets` : 'nothing waiting'}`,
        '',
        (repo.flag('sales_paused') ? '⏸ Sales paused · ' : '') + (repo.flag('publishing_paused') ? '⏸ Picks paused · ' : '') + stamp(),
      ].join('\n');
    },

    premium() {
      const p = stats.premium();
      const now = Date.now();
      return [
        '💎 <b>ADMIN · PREMIUM</b>',
        '',
        `Active subscribers: <b>${p.active.length}</b> · auto-renewing: <b>${p.recurring.renewing}</b>`,
        `Renewed at least once: ${p.renewedUsers} · ended in the last 7 days (not renewed): ${p.endedLast7d}`,
        '',
        '<b>Auto-renewal</b> (weekly / monthly)',
        `Payments last 30 days: <b>${p.recurring.paymentsPaid30d}</b> paid · ${p.recurring.paymentsFailed30d} failed`,
        `Payment failing now: ${p.recurring.pastDue} · renewal cancelled by member (30 d): ${p.recurring.canceled30d}`,
        `Lost for non-payment (30 d): ${p.recurring.lost30d} · disputes/refunds: ${p.recurring.reversed}` + (p.recurring.checkoutsOpen ? ` · checkouts open: ${p.recurring.checkoutsOpen}` : ''),
        '',
        '<b>Plans sold</b>',
        ...(p.byPlan.length
          ? p.byPlan.map((x) => `${esc(productName(x.plan_id))}: <b>${x.sold}</b> · ${money({ real: x.revenueReal, test: x.revenueTest })}`)
          : ['None yet']),
        '',
        '<b>Active now</b> (soonest to end first)',
        ...(p.active.length
          ? p.active.slice(0, 25).map((u) => {
              const days = Math.max(0, (Date.parse(u.ends_at) - now) / 86_400_000);
              return `${who(u)} · ${esc(productName(u.plan_id))} · ${u.renews ? '🔁 renews' : 'ends'} ${when(u.ends_at)} (${days < 1 ? '<b>today</b>' : `${Math.floor(days)} d`})`;
            })
          : ['Nobody']),
        ...(p.active.length > 25 ? [`… and ${p.active.length - 25} more`] : []),
        '',
        stamp(),
      ].join('\n');
    },

    sales() {
      const s = stats.sales();
      return [
        '💰 <b>ADMIN · SALES</b>',
        '',
        '<b>Revenue by product</b>',
        ...(s.byProduct.length
          ? s.byProduct.map((x) => `${esc(productName(x.product))}: <b>${x.purchases}</b> sales · ${x.buyers} buyers · ${money({ real: x.real, test: x.test })}`)
          : ['No sales yet']),
        '',
        '<b>Offers → purchases</b>',
        ...(s.offers.length
          ? s.offers.map(
              (x) =>
                `${esc(productName(x.product))}: shown ${x.shown} → bought <b>${x.bought}</b> (${pctOf(x.bought, x.bought + x.declined + x.expired)}) · no ${x.declined} · expired ${x.expired} · open ${x.open}`,
            )
          : ['No offers yet']),
        '',
        `Repeat buyers: <b>${s.repeatBuyers}</b>`,
        `Guarantees: offered ${s.guarantees.offered} · claimed ${s.guarantees.claimed}`,
        '',
        'What the sales agent has learned: /sales',
        stamp(),
      ].join('\n');
    },

    picks() {
      const p = stats.picks();
      const votes = p.votes7d.likes + p.votes7d.skips;
      return [
        '🎯 <b>ADMIN · PICKS</b>',
        '',
        `Today: <b>${p.today.won}W-${p.today.lost}L</b>` + (p.today.void ? `-${p.today.void}D` : ''),
        p.lastBatch ? `Last batch: ${when(p.lastBatch.publishedAt)} UTC (${esc(p.lastBatch.source)})` : 'No batch published yet',
        '',
        '<b>Record by product</b> (all time)',
        ...p.byProduct.map(
          (x) =>
            `${esc(x.product === 'free' ? 'Free picks' : productName(x.product))}: <b>${x.won}W-${x.lost}L</b>` +
            (x.void ? `-${x.void}D` : '') +
            ` (${pctOf(x.won, x.won + x.lost)}) · open ${x.open}`,
        ),
        '',
        `Follow buttons, 7 days: 👍 ${p.votes7d.likes} · 👎 ${p.votes7d.skips}` + (votes ? ` (${pctOf(p.votes7d.likes, votes)} in)` : ''),
        '',
        'Open picks with result buttons: /open',
        stamp(),
      ].join('\n');
    },

    engagement() {
      const board = engagementBoard(repo);
      const count = (l: Level) => board.filter((x) => x.e.level === l).length;
      const line = (x: (typeof board)[number]) =>
        `${LEVEL_ICON[x.e.level]} ${who(x.sub)} · <b>${x.e.score}</b>` + (x.e.trend ? ` ${x.e.trend > 0 ? '▲' : '▼'}${Math.abs(x.e.trend)}` : '') + (x.e.wonToo ? ` · 🙌 ${x.e.wonToo}` : '');
      const cooling = board.filter((x) => x.e.trend <= -10).slice(0, 8);
      return [
        '🔥 <b>ADMIN · ENGAGEMENT</b>',
        '<i>Score 0–100 from what each member does; actions lose half their weight every 7 days.</i>',
        '',
        `🔥 Hot (70+): <b>${count('hot')}</b> · 🙂 Warm (40–69): <b>${count('warm')}</b>`,
        `🧊 Cold (15–39): <b>${count('cold')}</b> · 💤 Dormant: <b>${count('dormant')}</b> · 🌱 New (first 3 days): <b>${count('new')}</b>`,
        '',
        '<b>Most engaged</b>',
        ...(board.length ? board.slice(0, 10).map(line) : ['Nobody yet']),
        ...(cooling.length ? ['', '<b>Cooling down this week</b>', ...cooling.map(line)] : []),
        '',
        'Details per member: /user &lt;id or @username&gt;',
        '',
        stamp(),
      ].join('\n');
    },

    funnel() {
      const f = stats.funnel();
      const step = (label: string, value: number, prev: number) => `${label}: <b>${value}</b>` + (prev ? ` <i>(${pctOf(value, prev)})</i>` : '');
      return [
        '🔻 <b>ADMIN · FUNNEL</b>',
        '<i>Users who reached each step (% of the step before)</i>',
        '',
        step('1. Started the bot', f.joined, 0),
        step('2. Chose a language', f.choseLanguage, f.joined),
        step('3. Received a pick', f.gotPick, f.choseLanguage),
        step('4. Saw a win', f.sawWin, f.gotPick),
        step('5. Got an offer', f.offered, f.sawWin),
        step('6. Bought', f.bought, f.offered),
        step('7. Bought again', f.boughtAgain, f.bought),
        '',
        `Premium (ever): <b>${f.premium}</b>`,
        `Invites: ${f.inviters} users brought <b>${f.invited}</b> friends`,
        '',
        stamp(),
      ].join('\n');
    },

    health() {
      const h = stats.health();
      let dbSize = '—';
      try {
        // SQLite keeps recent writes in a side file (-wal): count both.
        let bytes = statSync(runtime.dbPath).size;
        try {
          bytes += statSync(`${runtime.dbPath}-wal`).size;
        } catch {
          /* no side file */
        }
        dbSize = bytes < 1_048_576 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1_048_576).toFixed(1)} MB`;
      } catch {
        /* in-memory or missing */
      }
      const up = Math.floor((Date.now() - runtime.startedAt) / 60_000);
      const failed = h.jobs.filter((j) => j.status === 'failed');
      const pending = h.jobs.filter((j) => j.status === 'pending');
      return [
        '🩺 <b>ADMIN · HEALTH</b>',
        '',
        `Picks from: <b>${esc(runtime.engine)}</b> · payments: <b>${esc(runtime.payments)}</b>`,
        `Test buttons: ${runtime.simulation ? '<b>ON</b>' : 'off'} · running for ${up >= 60 ? `${Math.floor(up / 60)} h ${up % 60} min` : `${up} min`}`,
        '',
        '<b>Last 24 hours</b>',
        `Messages sent: <b>${h.sent24h}</b> · failed: <b>${h.sendErrors24h}</b>`,
        `Events logged: ${h.events24h}`,
        ...(h.lastError ? [`Last error (${when(h.lastError.at)}): <code>${esc(h.lastError.error)}</code>`] : []),
        '',
        '<b>Waiting</b>',
        `Scheduled jobs: ${pending.length ? pending.map((j) => `${esc(j.kind)} ×${j.n}`).join(', ') : 'none'}`,
        `Failed jobs: ${failed.length ? `<b>${failed.map((j) => `${esc(j.kind)} ×${j.n}`).join(', ')}</b>` : 'none'}`,
        `Sale follow-ups pending: ${h.followupsPending} · users mid-sale or waiting on a pick: ${h.waitingUsers}`,
        '',
        `Blocked the bot (7 days): ${h.blocked7d}`,
        `Images cached: ${h.imagesCached} · database: ${dbSize}`,
        '',
        stamp(),
      ].join('\n');
    },

    controls() {
      return [
        '⚙️ <b>ADMIN · CONTROLS</b>',
        '',
        `Automatic sales: <b>${repo.flag('sales_paused') ? '⏸ PAUSED' : '▶️ running'}</b>`,
        `New picks: <b>${repo.flag('publishing_paused') ? '⏸ PAUSED' : '▶️ running'}</b>`,
        '<i>Results are always sent. /subscription keeps working while sales are paused.</i>',
        '',
        '<b>Users</b>',
        '/users — every account with its numbers',
        '/user &lt;id or @username&gt; — everything about one account',
        '/grant &lt;id or @username&gt; &lt;days&gt; — give Premium',
        '/revoke &lt;id or @username&gt; — end Premium now (stops the renewal too)',
        '/revokeall — end every Premium (asks to confirm)',
        '/sendpick &lt;id or @username&gt; — send them the best open pick they don’t have',
        '/block &lt;id or @username&gt; — stop sending to a user',
        '/unblock &lt;id or @username&gt; — bring them back',
        '',
        '<b>Messages</b>',
        '/broadcast &lt;text&gt; — message to every active user (asks to confirm)',
        '/activate — send the promo and 2 picks to imported members, wave by wave (asks to confirm)',
        '/funnel — members in each of the 10 funnel stages, and today\'s moves',
        '/activity [hours] — what members did: who interacted, which buttons and commands (default: last 24 hours)',
        '/groups — the groups picks are sent by: members and record of each',
        '/simsub — test: play Kunfupay for your own subscription (renewal, failure, dispute…)',
        '',
        '<b>Other</b>',
        '/sales — what the sales agent has learned',
        '/testimonials — approve shared comments',
        '/open — open picks with result buttons',
      ].join('\n');
    },
  };

  return (section: Section) => ({ text: render[section](), kb: menu(section) });
}

export function registerAdminPanel(bot: Bot, deps: AdminDeps): void {
  const { repo, publisher, sender } = deps;
  const show = adminViews(deps);

  // What members did in the last hours: how many interacted, and with what.
  bot.command('activity', async (ctx) => {
    if (!isOwner(ctx.from?.id)) return;
    const hours = Math.min(24 * 30, Math.max(1, Number(ctx.match.trim()) || 24));
    const a = repo.activity(new Date(Date.now() - hours * 3600_000));
    const n = (v: number) => v.toLocaleString('en-US');
    const base = a.activated || 1;
    const pct = (v: number) => (v ? ` (${((v / base) * 100).toFixed(v / base < 0.1 ? 1 : 0)}%)` : '');
    const NAMES: Record<string, string> = {
      like: '👍 La juego', skip: '👎 Paso', change_language: '🌍 Cambia tu idioma', language: 'Chose a language', won_too: '🙌 I won too',
      share: '📣 Share your win', played_yes: '✅ Sí, los jugué', played_no: '👀 Todavía no', interest: 'Interested? (answered)', guarantee: 'Guarantee (answered)', country: 'Country',
    };
    const LINKS: Record<string, string> = { activation: '🌐 Visita Metrika.tips (promo)', pick: '🏆 Metrika button under a pick', pick_operator: '🎯 Bookmaker button under a pick', summary: 'Metrika button under a summary', stats: 'Metrika button in /stats' };
    const buttons = a.buttons.filter((b) => NAMES[b.label]).map((b) => `${NAMES[b.label]}: <b>${n(b.members)}</b>${pct(b.members)}`);
    const commands = a.commands.filter((c) => c.command && !['admin', 'activate', 'activity', 'funnel', 'groups', 'tickets', 'users', 'user'].includes(c.command)).map((c) => `/${esc(c.command)} ${n(c.members)}`);
    await ctx.reply(
      [
        `📈 <b>ACTIVITY</b> · last ${hours} h`,
        '',
        `Activated members: <b>${n(a.activated)}</b>` + (a.activatedSince ? ` (${n(a.activatedSince)} in this period)` : ''),
        `Did something: <b>${n(a.interacted)}</b>${pct(a.interacted)}`,
        '',
        '<b>Buttons</b> (members who tapped)',
        ...(buttons.length ? buttons : ['None yet.']),
        '',
        `<b>Commands</b>: ${commands.length ? commands.join(' · ') : 'none'}`,
        `Wrote a message: <b>${n(a.wrote)}</b>`,
        `Blocked the bot: <b>${n(a.blockedSince)}</b>`,
        '',
        ...(a.links.length
          ? ['<b>Links</b> (members who tapped)', ...a.links.map((x) => `${esc(LINKS[x.kind] ?? x.kind)}: <b>${n(x.members)}</b>${pct(x.members)}`)]
          : ['<i>Taps on links (Metrika, bookmakers) are not counted yet: they are once links go through the bot (LINK_BASE_URL). Until then Metrika’s analytics has them, under the campaign with this bot’s username.</i>']),
      ].join('\n'),
      { parse_mode: 'HTML' },
    );
  });

  // How the funnel is going: members in each stage, who left, and today's moves between stages.
  bot.command('funnel', async (ctx) => {
    if (!isOwner(ctx.from?.id)) return;
    await ctx.reply(funnelMessage(refreshFunnel(repo)), { parse_mode: 'HTML' });
  });

  // Picks go out by group: everyone in a group gets the same picks of a batch. Size and record of each.
  bot.command('groups', async (ctx) => {
    if (!isOwner(ctx.from?.id)) return;
    const groups = repo.groupOverview(7);
    if (groups.length === 0) return ctx.reply('No groups yet: they are made when the next batch arrives.');
    const { groupSize } = publisher.pace;
    const lines = groups.map((g) => {
      const settled = g.won + g.lost;
      const rate = settled ? ` · ${Math.round((g.won / settled) * 100)}%` : '';
      return `<b>Group ${g.grp}</b> · ${g.members.toLocaleString('en-US')} members · ${g.won}W-${g.lost}L${rate}${g.streak ? ` · streak ${Math.abs(g.streak)}${g.streak > 0 ? 'W' : 'L'}` : ''}${g.open ? ` · ${g.open} open` : ''}`;
    });
    await ctx.reply(
      [
        '👥 <b>GROUPS</b> · picks of the last 7 days',
        '',
        `Members are split by priority into groups of ${groupSize.toLocaleString('en-US')}: Premium and buyers first, then the most recently active. Everyone in a group gets the same picks of a batch; group 1 is sent first.`,
        '',
        ...lines,
      ].join('\n'),
      { parse_mode: 'HTML' },
    );
  });

  bot.command('admin', async (ctx) => {
    if (!isOwner(ctx.from?.id)) return;
    const { text, kb } = show('overview');
    await ctx.reply(text, { parse_mode: 'HTML', reply_markup: kb, link_preview_options: { is_disabled: true } });
  });

  bot.callbackQuery(/^adm:toggle:(sales_paused|publishing_paused)$/, async (ctx) => {
    if (!isOwner(ctx.from.id)) return ctx.answerCallbackQuery('Admins only');
    const key = ctx.match[1] as 'sales_paused' | 'publishing_paused';
    const on = !repo.flag(key);
    repo.setMeta(key, on ? '1' : '0');
    repo.logEvent(repo.getSubscriber(String(ctx.chat!.id))?.id ?? null, 'admin.toggle', { key, on });
    await ctx.answerCallbackQuery(on ? 'Paused' : 'Running again');
    const { text, kb } = show('controls');
    await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: kb }).catch(() => {});
  });

  bot.callbackQuery(/^adm:(overview|premium|sales|picks|funnel|health|controls)$/, async (ctx) => {
    if (!isOwner(ctx.from.id)) return ctx.answerCallbackQuery('Admins only');
    await ctx.answerCallbackQuery();
    const { text, kb } = show(ctx.match[1] as Section);
    // "message is not modified" when nothing changed: ignore.
    await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: kb, link_preview_options: { is_disabled: true } }).catch(() => {});
  });

  // --- Actions ------------------------------------------------------------------------

  const find = (q: string | undefined): Subscriber | undefined => (q ? repo.findSubscriber(q) : undefined);
  const audit = (ctx: { chat?: { id: number } }, action: string, data: object) =>
    repo.logEvent(ctx.chat ? (repo.getSubscriber(String(ctx.chat.id))?.id ?? null) : null, `admin.${action}`, data);

  bot.command('grant', async (ctx) => {
    if (!isOwner(ctx.from?.id)) return;
    const [q, daysRaw] = ctx.match.trim().split(/\s+/);
    const days = Number(daysRaw);
    const user = find(q);
    if (!user || !Number.isInteger(days) || days < 1 || days > 365) return ctx.reply('Usage: /grant <id or @username> <days 1–365>');
    if (!user.language || user.status !== 'active') return ctx.reply('That user is not active (no language chosen, or blocked).');
    await deps.sales().grantPremium(user, days);
    audit(ctx, 'grant', { userId: user.id, days });
    const until = repo.activeSubscription(user.id)!.ends_at;
    await ctx.reply(`💎 Premium given to ${who(user)} for ${days} day(s). Active until ${when(until)} UTC.`, { parse_mode: 'HTML' });
  });

  // Send one member the best open pick they don't have yet (what newcomers get by themselves).
  bot.command('sendpick', async (ctx) => {
    if (!isOwner(ctx.from?.id)) return;
    const user = find(ctx.match.trim());
    if (!user) return ctx.reply('Usage: /sendpick <id or @username>');
    if (!user.language || user.status !== 'active') return ctx.reply('That user is not active (no language chosen, or stopped).');
    const pick = await deps.publisher.sendFirstPick(user);
    audit(ctx, 'sendpick', { userId: user.id, pickId: pick?.id ?? null });
    await ctx.reply(pick ? `🎯 Sent to ${who(user)}: ${esc(pick.homeTeam)} v ${esc(pick.awayTeam)} @${pick.odds.toFixed(2)}` : `No open pick that ${who(user)} doesn't already have.`, { parse_mode: 'HTML' });
  });

  // End every Premium now (and stop every renewal). Asks to confirm.
  bot.command('revokeall', async (ctx) => {
    if (!isOwner(ctx.from?.id)) return;
    const n = repo.allSubscribers().filter((s) => repo.activeSubscription(s.id) || repo.renewingRecurring(s.id)).length;
    if (!n) return ctx.reply('Nobody has Premium right now.');
    await ctx.reply(`⚠️ End Premium for <b>${n}</b> member${n === 1 ? '' : 's'} now? Renewals are stopped too. No refunds are made.`, {
      parse_mode: 'HTML',
      reply_markup: new InlineKeyboard().text(`Yes, end ${n}`, 'adm:revokeall:yes').text('Cancel', 'adm:revokeall:no'),
    });
  });

  bot.callbackQuery(/^adm:revokeall:(yes|no)$/, async (ctx) => {
    if (!isOwner(ctx.from.id)) return ctx.answerCallbackQuery();
    await ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard() }).catch(() => undefined);
    if (ctx.match[1] === 'no') return ctx.answerCallbackQuery('Cancelled');
    await ctx.answerCallbackQuery();
    let n = 0;
    for (const s of repo.allSubscribers()) if (await deps.subscriptions().revoke(s)) n++;
    audit(ctx, 'revokeall', { members: n });
    await ctx.reply(`⛔ Premium ended for ${n} member${n === 1 ? '' : 's'}.`);
  });

  bot.command('revoke', async (ctx) => {
    if (!isOwner(ctx.from?.id)) return;
    const user = find(ctx.match.trim());
    if (!user) return ctx.reply('Usage: /revoke <id or @username>');
    const done = await deps.subscriptions().revoke(user);
    audit(ctx, 'revoke', { userId: user.id });
    await ctx.reply(done ? `⛔ Premium ended for ${who(user)}; the renewal is stopped too.` : `${who(user)} has no active Premium.`, { parse_mode: 'HTML' });
  });

  // Simulated payments: play the provider for your own subscription (renewal, failure, …).
  const SIM_ACTIONS = { renew: '🔁 Renewal paid', fail: '⚠️ Payment failed', suspend: '⛔ Suspended', cancel: '🔕 Cancelled at provider', dispute: '⚖️ Dispute', refund: '↩️ Refund' } as const;
  bot.command('simsub', async (ctx) => {
    if (!isOwner(ctx.from?.id)) return;
    if (!deps.sales().payments.simulated) return ctx.reply('Only with PAYMENTS=simulated.');
    const kb = new InlineKeyboard();
    Object.entries(SIM_ACTIONS).forEach(([k, label], i) => {
      kb.text(label, `simsub:${k}`);
      if (i % 2 === 1) kb.row();
    });
    await ctx.reply('🧪 <b>Simulate the payment provider</b> for your own Premium subscription:', { parse_mode: 'HTML', reply_markup: kb });
  });

  bot.callbackQuery(/^simsub:(\w+)$/, async (ctx) => {
    if (!isOwner(ctx.from.id)) return ctx.answerCallbackQuery();
    const sub = repo.getSubscriber(String(ctx.chat!.id));
    const what = ctx.match[1] as keyof typeof SIM_ACTIONS;
    if (!sub || !(what in SIM_ACTIONS)) return ctx.answerCallbackQuery();
    await ctx.answerCallbackQuery(await deps.subscriptions().simulate(sub, what));
  });

  bot.command('block', async (ctx) => {
    if (!isOwner(ctx.from?.id)) return;
    const user = find(ctx.match.trim());
    if (!user) return ctx.reply('Usage: /block <id or @username>');
    repo.setBanned(user.id);
    audit(ctx, 'block', { userId: user.id });
    await ctx.reply(`⛔ ${who(user)} will not receive anything more. Undo with /unblock ${user.id}`, { parse_mode: 'HTML' });
  });

  bot.command('unblock', async (ctx) => {
    if (!isOwner(ctx.from?.id)) return;
    const user = find(ctx.match.trim());
    if (!user) return ctx.reply('Usage: /unblock <id or @username>');
    repo.setUnblocked(user.id);
    audit(ctx, 'unblock', { userId: user.id });
    await ctx.reply(`✅ ${who(user)} is active again.`, { parse_mode: 'HTML' });
  });

  // Broadcast: preview first, sent only after the admin confirms. One pending text per admin.
  const pendingBroadcast = new Map<number, string>();

  bot.command('broadcast', async (ctx) => {
    if (!isOwner(ctx.from?.id)) return;
    const text = ctx.match.trim();
    if (!text) return ctx.reply('Usage: /broadcast <text>  (HTML allowed: <b>bold</b>, <i>italic</i>, links)');
    pendingBroadcast.set(ctx.from!.id, text);
    const count = repo.activeSubscribers().length;
    try {
      await ctx.reply(`📣 <b>Preview</b> · will go to <b>${count}</b> active user(s):\n\n${text}`, {
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        reply_markup: new InlineKeyboard().text(`✅ Send to ${count}`, 'adm:bc:send').text('Cancel', 'adm:bc:cancel'),
      });
    } catch {
      pendingBroadcast.delete(ctx.from!.id);
      await ctx.reply('That text has broken HTML (an unclosed tag?). Fix it and try again.');
    }
  });

  bot.callbackQuery(/^adm:bc:(send|cancel)$/, async (ctx) => {
    if (!isOwner(ctx.from.id)) return ctx.answerCallbackQuery('Admins only');
    const text = pendingBroadcast.get(ctx.from.id);
    pendingBroadcast.delete(ctx.from.id);
    await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
    if (ctx.match[1] === 'cancel' || !text) return ctx.answerCallbackQuery(text ? 'Cancelled' : 'Nothing to send');
    await ctx.answerCallbackQuery('Sending…');
    const users = repo.activeSubscribers();
    let sent = 0;
    for (const u of users) {
      if (await publisher.deliver(u, null, 'text', () => sender.sendText(u, text), { what: 'broadcast' })) sent++;
    }
    audit(ctx, 'broadcast', { sent, failed: users.length - sent, length: text.length });
    await ctx.reply(`📣 Sent to ${sent} of ${users.length} user(s).` + (sent < users.length ? ` ${users.length - sent} failed (see Health).` : ''));
  });
}
