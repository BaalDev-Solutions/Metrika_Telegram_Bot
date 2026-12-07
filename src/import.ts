import type { ImportedMember, Repo } from './db/repo.js';
import { authorized } from './export.js';
import type { WebhookHandler } from './webhooks.js';

/** Most members in one request; `pnpm import:members` sends them in smaller batches. */
export const IMPORT_BATCH_MAX = 10_000;

/**
 * POST /import/members — adds members who started this Telegram bot before (a ManyChat export).
 * Only with `Authorization: Bearer <EXPORT_TOKEN>`. Body: { source, bot, members: [{ telegram_user_id,
 * first_name, last_name, username, subscribed_at, last_interaction }] }.
 * Imported members get no language, so the bot sends them nothing until they press Start.
 * `bot` is the username of the bot they started, kept on each member: with several bots running,
 * it says which one can reach them. Members already in the bot are left as they are (their label
 * too); running it twice adds nobody twice.
 */
export function memberImportHandler(token: string, repo: Repo): WebhookHandler {
  return async (raw, headers) => {
    if (!authorized(headers, token)) return { status: 401, body: { error: 'Unauthorized' } };
    let body: { source?: unknown; bot?: unknown; members?: unknown };
    try {
      body = JSON.parse(raw.toString('utf8'));
    } catch {
      return { status: 400, body: { error: 'Body must be JSON' } };
    }
    const source = typeof body.source === 'string' && /^[a-z0-9_-]{1,32}$/.test(body.source) ? body.source : null;
    if (!source) return { status: 400, body: { error: 'source must be a short tag such as einstein' } };
    // The bot these members started: only it can message them, so every imported member carries it.
    const bot = typeof body.bot === 'string' && /^@?[a-z][a-z0-9_]{3,31}$/i.test(body.bot) ? body.bot.replace(/^@/, '').toLowerCase() : null;
    if (!bot) return { status: 400, body: { error: "bot must be the username of the bot the members started, such as einstein_bot" } };
    if (!Array.isArray(body.members)) return { status: 400, body: { error: 'members must be a list' } };
    if (body.members.length > IMPORT_BATCH_MAX) return { status: 413, body: { error: `At most ${IMPORT_BATCH_MAX} members per request` } };

    const rows: ImportedMember[] = [];
    let invalid = 0;
    for (const m of body.members as Array<Record<string, unknown>>) {
      const row = parseMember(m);
      if (row) rows.push(row);
      else invalid++;
    }
    const added = repo.importMembers(rows, source, bot);
    return { status: 200, body: { bot, received: body.members.length, added, existing: rows.length - added, invalid } };
  };
}

const text = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

/** 'YYYY-MM-DD HH:MM:SS' or an ISO time → the format SQLite's datetime() stores; anything else → null. */
function sqlTime(v: unknown): string | null {
  if (typeof v !== 'string' || !v.trim()) return null;
  const s = v.trim();
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) return s;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().replace('T', ' ').slice(0, 19);
}

function parseMember(m: Record<string, unknown> | null): ImportedMember | null {
  if (!m || typeof m !== 'object') return null;
  const id = String(m.telegram_user_id ?? '').trim();
  if (!/^\d{1,20}$/.test(id)) return null;
  return {
    externalId: id,
    username: text(m.username, 64)?.replace(/^@/, '') ?? null,
    firstName: text(m.first_name, 128),
    lastName: text(m.last_name, 128),
    joinedAt: sqlTime(m.subscribed_at),
    lastSeenAt: sqlTime(m.last_interaction),
  };
}
