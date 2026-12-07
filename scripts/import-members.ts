/**
 * Adds members who started this Telegram bot before (a ManyChat export as CSV) to the live bot.
 *   pnpm import:members <file.csv> --source einstein --bot <username>            → imports
 *   pnpm import:members <file.csv> --source einstein --bot <username> --dry-run  → only checks the file
 * --bot is the username of the bot the members started: each member keeps it, because only that
 * bot can message them (several bots may run at once).
 * The CSV needs a header row with telegram_user_id; first_name, last_name, username,
 * subscribed_at and last_interaction are used when present. Members get no language,
 * so the bot sends them nothing until they press Start. Running it twice adds nobody twice.
 * Needs EXPORT_TOKEN in .env (the same as in Render). BOT_URL defaults to the Render service.
 * Keep the file out of the repository: it is members' personal data.
 */
import 'dotenv/config';
import { readFileSync } from 'node:fs';

const BATCH = 2_000;
const args = process.argv.slice(2);
const file = args[0]?.startsWith('--') ? undefined : args[0];
const source = args[args.indexOf('--source') + 1];
const bot = args.includes('--bot') ? (args[args.indexOf('--bot') + 1] ?? '').replace(/^@/, '') : '';
const dryRun = args.includes('--dry-run');
if (!file || !args.includes('--source') || !source || !/^[a-z0-9_-]{1,32}$/.test(source) || !/^[a-z][a-z0-9_]{3,31}$/i.test(bot)) {
  console.error('Usage: pnpm import:members <file.csv> --source <tag> --bot <username> [--dry-run]');
  console.error('  --source  where they come from (a-z, 0-9, - or _), e.g. einstein');
  console.error('  --bot     username of the bot they started: only that bot can message them');
  process.exit(1);
}

/** RFC 4180 CSV: quoted fields may hold commas, quotes ("") and line breaks. */
function parseCsv(input: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (quoted) {
      if (c === '"' && input[i + 1] === '"') (field += '"'), i++;
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') row.push(field), (field = '');
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && input[i + 1] === '\n') i++;
      row.push(field), rows.push(row), (row = []), (field = '');
    } else field += c;
  }
  if (field || row.length) row.push(field), rows.push(row);
  return rows;
}

const [header, ...lines] = parseCsv(readFileSync(file, 'utf8').replace(/^﻿/, ''));
const col = (name: string) => header.indexOf(name);
if (col('telegram_user_id') < 0) {
  console.error('The CSV has no telegram_user_id column.');
  process.exit(1);
}
const pick = (r: string[], name: string) => (col(name) >= 0 ? (r[col(name)] ?? '') : '');
const members = lines
  .filter((r) => /^\d+$/.test(pick(r, 'telegram_user_id').trim()))
  .map((r) => ({
    telegram_user_id: pick(r, 'telegram_user_id').trim(),
    first_name: pick(r, 'first_name'),
    last_name: pick(r, 'last_name'),
    username: pick(r, 'username'),
    subscribed_at: pick(r, 'subscribed_at'),
    last_interaction: pick(r, 'last_interaction'),
  }));
const unique = new Set(members.map((m) => m.telegram_user_id)).size;
console.log(`${file}: ${lines.length} rows, ${members.length} with a Telegram id (${unique} different), source "${source}", bot @${bot.toLowerCase()}`);
if (dryRun) process.exit(0);

const BOT_URL = (process.env.BOT_URL || 'https://metrika-telegram-bot.onrender.com').replace(/\/$/, '');
const token = process.env.EXPORT_TOKEN ?? '';
if (!token) {
  console.error('EXPORT_TOKEN is not set in .env (it must match the one in Render).');
  process.exit(1);
}

const total = { added: 0, existing: 0, invalid: 0 };
for (let i = 0; i < members.length; i += BATCH) {
  const res = await fetch(`${BOT_URL}/import/members`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ source, bot, members: members.slice(i, i + BATCH) }),
  });
  if (!res.ok) {
    console.error(
      res.status === 401
        ? 'The bot refused the token: EXPORT_TOKEN in .env must match the one in Render.'
        : res.status === 404
          ? 'The bot has no import: set EXPORT_TOKEN in Render and wait for the restart.'
          : `The bot answered ${res.status}: ${await res.text()}`,
    );
    console.error(`Stopped after ${i} members. Run it again: members already imported are skipped.`);
    process.exit(1);
  }
  const r = (await res.json()) as { added: number; existing: number; invalid: number };
  total.added += r.added;
  total.existing += r.existing;
  total.invalid += r.invalid;
  process.stdout.write(`\r${Math.min(i + BATCH, members.length)} / ${members.length} sent`);
}
console.log(`\nAdded ${total.added}, already in the bot ${total.existing}, invalid ${total.invalid}.`);
