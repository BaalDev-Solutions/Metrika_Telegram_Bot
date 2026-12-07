/**
 * Downloads members' support tickets from the live bot, for the daily review.
 *   pnpm tickets              → the last 24 hours
 *   pnpm tickets 7            → the last 7 days
 *   pnpm tickets 2026-12-01   → since that date (UTC)
 * Needs EXPORT_TOKEN in .env, the same value as in Render. BOT_URL defaults to the Render service.
 * Saves data/tickets/<today>.json (git-ignored: tickets are members' own words) and prints them.
 */
import 'dotenv/config';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const BOT_URL = (process.env.BOT_URL || 'https://metrika-telegram-bot.onrender.com').replace(/\/$/, '');
const token = process.env.EXPORT_TOKEN ?? '';
if (!token) {
  console.error('EXPORT_TOKEN is not set in .env (it must match the one in Render).');
  process.exit(1);
}

const arg = process.argv[2];
const since = !arg ? new Date(Date.now() - 24 * 3600_000) : /^\d+$/.test(arg) ? new Date(Date.now() - Number(arg) * 24 * 3600_000) : new Date(arg);
if (Number.isNaN(since.getTime())) {
  console.error(`"${arg}" is neither a number of days nor a date such as 2026-12-01.`);
  process.exit(1);
}

type Ticket = {
  id: number;
  created_at: string;
  category: string;
  text: string;
  has_media: boolean;
  status: string;
  answer: string | null;
  member_id: number;
  bot: string | null;
  language: string | null;
  member_since: string | null;
  purchases: number;
  premium: boolean;
  admin: boolean;
};

const res = await fetch(`${BOT_URL}/export/tickets?since=${encodeURIComponent(since.toISOString())}`, {
  headers: { Authorization: `Bearer ${token}` },
});
if (!res.ok) {
  console.error(
    res.status === 401
      ? 'The bot refused the token: EXPORT_TOKEN in .env must match the one in Render.'
      : res.status === 404
        ? 'The bot has no ticket export: set EXPORT_TOKEN in Render and wait for the restart.'
        : `The bot answered ${res.status}.`,
  );
  process.exit(1);
}
const data = (await res.json()) as { generated_at: string; since: string; count: number; tickets: Ticket[] };

const dir = fileURLToPath(new URL('../data/tickets/', import.meta.url));
mkdirSync(dir, { recursive: true });
const file = `${dir}${data.generated_at.slice(0, 10)}.json`;
writeFileSync(file, JSON.stringify(data, null, 2));

const members = data.tickets.filter((t) => !t.admin);
const byTopic = new Map<string, number>();
for (const t of members) byTopic.set(t.category, (byTopic.get(t.category) ?? 0) + 1);
console.log(`Tickets since ${data.since.slice(0, 16).replace('T', ' ')} UTC: ${members.length} from members, ${data.count - members.length} from admins`);
if (byTopic.size) console.log([...byTopic].map(([k, n]) => `${k} ${n}`).join(' · '));
for (const t of data.tickets) {
  const who = [
    t.admin ? 'admin' : `member ${t.member_id}`,
    t.bot ? `@${t.bot}` : null,
    t.language ?? '?',
    t.premium ? 'Premium' : null,
    t.purchases ? `${t.purchases} purchase${t.purchases > 1 ? 's' : ''}` : null,
    t.member_since ? `joined ${t.member_since.slice(0, 10)}` : null,
  ]
    .filter(Boolean)
    .join(', ');
  console.log(`\n#${t.id} · ${t.created_at.slice(0, 16)} · ${t.category} · ${t.status}${t.has_media ? ' · screenshot' : ''} · ${who}`);
  console.log(`  ${t.text.replace(/\n/g, '\n  ')}`);
  if (t.answer) console.log(`  ↳ answered: ${t.answer.replace(/<[^>]+>/g, '').replace(/\n/g, '\n    ')}`);
}
console.log(`\nSaved ${file}`);
