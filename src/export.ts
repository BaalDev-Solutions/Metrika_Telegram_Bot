import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import type { Repo } from './db/repo.js';
import type { ReadResult } from './webhooks.js';

/**
 * GET /export/tickets?since=… — members' support tickets for the daily review (`pnpm tickets`).
 * Only with `Authorization: Bearer <EXPORT_TOKEN>`; any other request gets 401 and no data.
 * `since` is a date or date-time (UTC); without it, the last 24 hours.
 * No names, usernames or Telegram ids leave the bot: a member is a number, plus the context
 * that helps read the ticket (the bot they started, language, when they joined, paid purchases, Premium now).
 * `admin: true` marks tickets written by the owners' own accounts (tests).
 */
export function ticketExportHandler(token: string, repo: Repo, adminIds: number[], now: () => Date = () => new Date()): (url: URL, headers: IncomingHttpHeaders) => ReadResult {
  return (url, headers) => {
    if (!authorized(headers, token)) return { status: 401, body: { error: 'Unauthorized' } };
    const at = now();
    const raw = url.searchParams.get('since');
    const since = raw ? new Date(raw) : new Date(at.getTime() - 24 * 3600_000);
    if (Number.isNaN(since.getTime())) return { status: 400, body: { error: 'since must be a date, such as 2026-12-07' } };
    const sqlSince = since.toISOString().replace('T', ' ').slice(0, 19); // the format SQLite's datetime('now') stores
    const tickets = repo.ticketsSince(sqlSince, at).map(({ external_id, has_media, premium, ...t }) => ({
      ...t,
      has_media: !!has_media,
      premium: !!premium,
      admin: external_id !== null && adminIds.includes(Number(external_id)),
    }));
    return { status: 200, body: { generated_at: at.toISOString(), since: since.toISOString(), count: tickets.length, tickets } };
  };
}

/** Constant-time check of the bearer token (hashing first makes both sides the same length). */
export function authorized(headers: IncomingHttpHeaders, token: string): boolean {
  if (!token) return false;
  const given = /^Bearer (.+)$/.exec(headers.authorization ?? '')?.[1] ?? '';
  const hash = (s: string) => createHash('sha256').update(s).digest();
  return timingSafeEqual(hash(given), hash(token));
}
