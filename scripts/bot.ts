/**
 * Follow and steer the live bot from here (it reads the bot's own database through its owner API).
 *   pnpm bot funnel            members in each funnel stage, who left, today's moves
 *   pnpm bot history [days]    members placing free bets, free winners and buyers at the end of each day
 *   pnpm bot sales             every real sale: the offer, reminders and picks the member was sent
 *   pnpm bot guarantees        every guarantee: declined, sent (which pick, its result) or still waiting
 *   pnpm bot activity [hours]  who interacted, and with which buttons, links and commands (default 24)
 *   pnpm bot sources [prefix]  members by campaign tag (the start value of the link), e.g. vb_
 *   pnpm bot groups            size and record of each group
 *   pnpm bot wave              a running activation wave, who is still waiting, open picks
 *   pnpm bot overview          members, picks, revenue, Premium, the pause switches
 *   pnpm bot system [hours]    every wave and broadcast: how many, how long, what failed
 *   pnpm bot profile [seconds] where the bot's processor time goes right now (default 20 s)
 *   pnpm bot pause sales|picks      pnpm bot resume sales|picks
 * Add --json for the raw answer (to build analytics on). Needs EXPORT_TOKEN in .env, the same as
 * in Render; BOT_URL defaults to the Render service. Numbers only: no names or Telegram ids.
 * Nothing here sends a message to a member.
 */
import 'dotenv/config';
import { funnelMessage, type FunnelOverview } from '../src/core/funnel.js';

const BOT_URL = (process.env.BOT_URL || 'https://metrika-telegram-bot.onrender.com').replace(/\/$/, '');
const token = process.env.EXPORT_TOKEN ?? '';
const args = process.argv.slice(2).filter((a) => a !== '--json');
const json = process.argv.includes('--json');
const [command, arg] = args;
const n = (v: unknown) => Number(v ?? 0).toLocaleString('en-US');

if (!token) fail('EXPORT_TOKEN is not set in .env (it must match the one in Render).');
if (!command) fail('Usage: pnpm bot funnel | history [days] | sales | guarantees | activity [hours] | sources [prefix] | groups | wave | overview | system [hours] | pause sales|picks | resume sales|picks   [--json]');

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

async function call(path: string, body?: object): Promise<any> {
  const res = await fetch(`${BOT_URL}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) fail('The bot refused the token: EXPORT_TOKEN in .env must match the one in Render.');
  if (res.status === 404) fail('The bot does not have this yet: it needs the latest code deployed, and EXPORT_TOKEN set in Render.');
  if (!res.ok) fail(`The bot answered ${res.status}: ${await res.text()}`);
  return res.json();
}

const pctOf = (base: number) => (v: number) => (base && v ? ` (${((v / base) * 100).toFixed(v / base < 0.1 ? 1 : 0)}%)` : '');

switch (command) {
  case 'funnel': {
    const o = (await call('/owner/funnel')) as FunnelOverview;
    console.log(json ? JSON.stringify(o, null, 2) : funnelMessage(o).replace(/<[^>]+>/g, ''));
    break;
  }
  case 'history': {
    const h = await call(`/owner/funnel-history?days=${Number(arg) || 30}`);
    if (json) {
      console.log(JSON.stringify(h, null, 2));
      break;
    }
    console.log('FUNNEL HISTORY · end of each day (UTC), members who later left included');
    console.log('day · placing free bets · free winners · buyers');
    for (const d of h.history) console.log(`  ${d.day}: ${n(d.stages[2])} · ${n(d.stages[3])} · ${n(d.stages.slice(4).reduce((a: number, b: number) => a + b, 0))}`);
    break;
  }
  case 'sales': {
    // The detail is nested (offer, reminders, picks, events), so it is always printed raw.
    console.log(JSON.stringify(await call('/owner/sales'), null, 2));
    break;
  }
  case 'guarantees': {
    const r = await call('/owner/guarantees');
    if (json) {
      console.log(JSON.stringify(r, null, 2));
      break;
    }
    const icon: Record<string, string> = { sent: '✅', waiting: '⏳', 'not sent': '⚠️', offered: '❔', declined: '✖️' };
    console.log(`GUARANTEES · ${String(r.at).slice(0, 16).replace('T', ' ')} UTC`);
    for (const g of r.guarantees) {
      const head = `${icon[g.state] ?? '·'} member ${g.member} · lost ${g.lostProduct ?? '?'} · offered ${String(g.offeredAt).slice(0, 16)} · ${g.state}`;
      const tail =
        g.state === 'sent'
          ? ` ${String(g.sentAt).slice(0, 16)}: ${g.pick?.match} · ${g.pick?.selection} @${g.pick?.odds} · ${g.result}`
          : g.state === 'waiting'
            ? ` for ${n(g.waitingMinutes)} min`
            : '';
      console.log(head + tail);
    }
    if (!r.guarantees.length) console.log('  none yet');
    break;
  }
  case 'activity': {
    const a = await call(`/owner/activity?hours=${Number(arg) || 24}`);
    if (json) {
      console.log(JSON.stringify(a, null, 2));
      break;
    }
    const pct = pctOf(a.activated);
    console.log(`ACTIVITY · last ${a.hours} h`);
    console.log(`Activated members: ${n(a.activated)}${a.activatedSince ? ` (${n(a.activatedSince)} in this period)` : ''}`);
    console.log(`Did something: ${n(a.interacted)}${pct(a.interacted)}`);
    console.log('\nButtons (members who tapped)');
    for (const b of a.buttons) if (b.label !== 'other') console.log(`  ${b.label}: ${n(b.members)}${pct(b.members)} · ${n(b.taps)} taps`);
    if (!a.buttons.length) console.log('  none yet');
    console.log('\nLinks (members who tapped)');
    for (const l of a.links) console.log(`  ${l.kind}: ${n(l.members)}${pct(l.members)} · ${n(l.taps)} taps`);
    if (!a.links.length) console.log('  not counted: links do not go through the bot yet (LINK_BASE_URL)');
    console.log(`\nCommands: ${a.commands.map((c: any) => `/${c.command} ${n(c.members)}`).join(' · ') || 'none'}`);
    console.log(`Wrote a message: ${n(a.wrote)}`);
    console.log(`Blocked the bot: ${n(a.blockedSince)}`);
    break;
  }
  case 'sources': {
    const r = await call(`/owner/sources?prefix=${encodeURIComponent(arg ?? '')}`);
    if (json) {
      console.log(JSON.stringify(r, null, 2));
      break;
    }
    console.log(`SOURCES · tags that begin with "${r.prefix}" · ${String(r.at).slice(0, 16).replace('T', ' ')} UTC`);
    console.log('tag · started (new to the bot) · chose a language · blocked · came back a day later · already members');
    for (const x of r.sources) console.log(`  ${x.tag}: ${n(x.started)} (${n(x.brandNew)}) · ${n(x.language)} · ${n(x.blocked)} · ${n(x.cameBack)} · ${n(x.returning)}`);
    if (!r.sources.length) console.log('  none');
    break;
  }
  case 'groups': {
    const g = await call('/owner/groups');
    if (json) {
      console.log(JSON.stringify(g, null, 2));
      break;
    }
    console.log(`GROUPS · ${n(g.groupSize)} members each · picks of the last 7 days`);
    for (const x of g.groups) {
      const settled = x.won + x.lost;
      console.log(`  Group ${x.grp}: ${n(x.members)} members · ${x.won}W-${x.lost}L${settled ? ` · ${Math.round((x.won / settled) * 100)}%` : ''}${x.streak ? ` · streak ${Math.abs(x.streak)}${x.streak > 0 ? 'W' : 'L'}` : ''}${x.open ? ` · ${x.open} open` : ''}`);
    }
    if (!g.groups.length) console.log('  none yet: they are made when the next batch arrives');
    break;
  }
  case 'wave': {
    const w = await call('/owner/wave');
    if (json) {
      console.log(JSON.stringify(w, null, 2));
      break;
    }
    console.log(`WAVE · @${w.bot}`);
    if (w.running && w.progress) console.log(`Running: ${n(w.progress.done)} of ${n(w.progress.planned)} · activated ${n(w.progress.sent)} · had blocked ${n(w.progress.blocked)} · failed ${n(w.progress.failed)} · picks ${n(w.progress.picks)}`);
    else console.log('No wave is running.');
    console.log(`Still waiting: ${n(w.waiting.all)} (30 days ${n(w.waiting.d30)} · 90 days ${n(w.waiting.d90)} · a year ${n(w.waiting.d365)}) · already activated ${n(w.waiting.activated)}`);
    console.log(`Picks that can be bet on now: ${w.openPicks ?? '?'}`);
    break;
  }
  case 'overview': {
    const o = await call('/owner/overview');
    if (json) {
      console.log(JSON.stringify(o, null, 2));
      break;
    }
    const settled = o.picks.won7d + o.picks.lost7d;
    console.log(`OVERVIEW · ${String(o.at).slice(0, 16).replace('T', ' ')} UTC`);
    console.log(`Members: ${n(o.users.active)} active · ${n(o.users.noLanguage)} not activated · ${n(o.users.blocked)} blocked · new today ${n(o.users.newToday)}`);
    console.log(`Picks: sent today ${n(o.picks.sentToday)} · open ${n(o.picks.open)} · last 7 days ${o.picks.won7d}W-${o.picks.lost7d}L${settled ? ` (${Math.round((o.picks.won7d / settled) * 100)}%)` : ''}`);
    console.log(`Revenue: today €${Number(o.revenue.today.real).toFixed(2)} · 7 days €${Number(o.revenue.d7.real).toFixed(2)} · 30 days €${Number(o.revenue.d30.real).toFixed(2)}`);
    console.log(`Premium active: ${n(o.premium.active)} · paying members (30 days): ${n(o.payers.real30d)}${o.pendingCheckouts !== undefined ? ` · open checkouts ${n(o.pendingCheckouts)}` : ''}`);
    console.log(`Switches: sales ${o.switches.salesPaused ? 'PAUSED' : 'on'} · picks ${o.switches.picksPaused ? 'PAUSED' : 'on'}`);
    break;
  }
  case 'system': {
    const s = await call(`/owner/system?hours=${Number(arg) || 24}`);
    if (json) {
      console.log(JSON.stringify(s, null, 2));
      break;
    }
    console.log(`SYSTEM · last ${s.hours} h`);
    if (s.disk) console.log(`Disk: ${(s.disk.usedBytes / 1024 ** 3).toFixed(1)} of ${(s.disk.totalBytes / 1024 ** 3).toFixed(1)} GB used (${s.disk.pct}%)`);
    if (s.savingStoppedAt !== undefined) console.log(s.savingStoppedAt ? `SAVING FAILS since ${String(s.savingStoppedAt).slice(0, 16).replace('T', ' ')} UTC: all sending is stopped` : 'Saving: works');
    for (const r of s.runs) {
      const d = r.data;
      console.log(
        r.type === 'system.wave'
          ? `  ${r.at} wave: ${n(d.activated)} activated of ${n(d.planned)} · had blocked ${n(d.blocked)} · failed ${n(d.failed)} · ${n(d.picks)} picks · ${Math.round(Number(d.seconds) / 60)} min${d.stopped ? ` · stopped: ${d.stopped}` : ''}`
          : `  ${r.at} ${d.kind}: ${n(d.sent)} sent to ${n(d.members)} members · failed ${n(d.failed)} · ${n(d.seconds)} s`,
      );
    }
    if (!s.runs.length) console.log('  no wave or broadcast recorded');
    console.log(`Sends that failed: ${s.failedSends.map((f: any) => `${n(f.n)} × ${f.reason}`).join(' · ') || 'none'}`);
    break;
  }
  case 'profile': {
    const p = await call(`/owner/profile?seconds=${Number(arg) || 20}`);
    if (json) {
      console.log(JSON.stringify(p, null, 2));
      break;
    }
    console.log(`PROFILE · ${p.seconds} s · working ${p.busyPct}% of the time`);
    console.log('\nOur functions (time inside them, what they call included)');
    for (const f of p.own) console.log(`  ${String(f.pct).padStart(5)}%  ${f.fn}`);
    console.log('\nWhere the time is actually spent');
    for (const f of p.self) console.log(`  ${String(f.pct).padStart(5)}%  ${f.fn}`);
    break;
  }
  case 'pause':
  case 'resume': {
    if (arg !== 'sales' && arg !== 'picks') fail(`Usage: pnpm bot ${command} sales|picks`);
    const out = await call('/owner/switch', { name: arg, paused: command === 'pause' });
    console.log(`Sales: ${out.switches.salesPaused ? 'PAUSED' : 'on'} · picks: ${out.switches.picksPaused ? 'PAUSED' : 'on'}`);
    break;
  }
  default:
    fail(`Unknown command "${command}".`);
}
