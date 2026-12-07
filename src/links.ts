import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Repo } from './db/repo.js';
import type { ReadHandler } from './webhooks.js';

/**
 * Counting taps on link buttons. Telegram tells a bot about taps on its own buttons, never about
 * links, so a link to metrika.tips can go through the bot first: GET /go records the tap for
 * that member (`link.click`) and sends them straight on. Only with LINK_BASE_URL set; without it
 * links go direct, as before.
 *
 * The address carries the member's number in the bot (not a Telegram id), the kind of link, the
 * pick and the destination, signed with a key derived from EXPORT_TOKEN: a link nobody signed
 * goes nowhere, so /go cannot be used to forward visitors to other sites.
 */
const sign = (secret: string, memberId: string, kind: string, pickId: string, url: string): string =>
  createHmac('sha256', `links:${secret}`).update(`${memberId}|${kind}|${pickId}|${url}`).digest('hex').slice(0, 24);

/** The address to put on a button: through /go for metrika.tips links, unchanged for anything else. */
export function trackedUrl(base: string, secret: string, memberId: number, url: string, pickId = ''): string {
  if (!base || !secret) return url;
  let kind: string;
  try {
    const u = new URL(url);
    if (!/(^|\.)metrika\.tips$/.test(u.hostname)) return url; // payments, share links, anything else: never touched
    kind = u.searchParams.get('utm_content') ?? 'link';
  } catch {
    return url;
  }
  const q = new URLSearchParams({ m: String(memberId), k: kind, p: pickId, u: url, s: sign(secret, String(memberId), kind, pickId, url) });
  return `${base.replace(/\/$/, '')}/go?${q.toString()}`;
}

type Button = { text: string; url?: string; [k: string]: unknown };

/** A copy of an inline keyboard with its metrika.tips links going through /go for this member. */
export function trackKeyboard<K extends { inline_keyboard: Button[][] }>(base: string, secret: string, memberId: number, keyboard: K, pickId = ''): { inline_keyboard: Button[][] } {
  return { inline_keyboard: keyboard.inline_keyboard.map((row) => row.map((b) => (typeof b.url === 'string' ? { ...b, url: trackedUrl(base, secret, memberId, b.url, pickId) } : b))) };
}

/** GET /go: checks the signature, records the tap and sends the visitor on. */
export function goHandler(secret: string, repo: Repo): ReadHandler {
  return (url) => {
    const p = url.searchParams;
    const [m, k, pick, to, s] = [p.get('m') ?? '', p.get('k') ?? '', p.get('p') ?? '', p.get('u') ?? '', p.get('s') ?? ''];
    const expected = sign(secret, m, k, pick, to);
    if (!to || s.length !== expected.length || !timingSafeEqual(Buffer.from(s), Buffer.from(expected))) return { status: 404, body: { error: 'Not found' } };
    const sub = repo.getSubscriberById(Number(m));
    if (sub) repo.logEvent(sub.id, 'link.click', { kind: k, ...(pick ? { pickId: pick } : {}), stage: sub.stage ?? null });
    return { status: 302, body: {}, redirect: to };
  };
}
