import { statfsSync } from 'node:fs';
import { esc } from './text.js';

/**
 * Telling the owners when something is wrong (owner, 2026-12-11: "the bot has to warn the admin
 * when there is a problem"). Until then a problem was only a line in the host's logs: on
 * 2026-12-10 the disk filled, the bot could not save for eleven hours, and nobody was told.
 *
 * A problem is told at once the first time. While it goes on it is told again at most once
 * every `repeatMs`, with how often it happened in between, and never more than `maxPerHour`
 * alerts in an hour: an alert that arrives every two seconds is not read.
 */
export class Alerter {
  private readonly open = new Map<string, { last: number; more: number }>();
  private recent: number[] = [];

  constructor(
    private readonly notify: (html: string) => Promise<void>,
    private readonly opts: { repeatMs?: number; maxPerHour?: number; now?: () => number } = {},
  ) {}

  private now(): number {
    return (this.opts.now ?? Date.now)();
  }

  /** A problem, named by `key`. True when the owners were told now. */
  problem(key: string, html: string, repeatMs = this.opts.repeatMs ?? 30 * 60_000): boolean {
    const now = this.now();
    const known = this.open.get(key);
    if (known && now - known.last < repeatMs) {
      known.more++;
      return false;
    }
    const max = this.opts.maxPerHour ?? 12;
    this.recent = this.recent.filter((t) => now - t < 3_600_000);
    if (this.recent.length >= max) return false;
    this.recent.push(now);
    this.open.set(key, { last: now, more: 0 });
    const more = known?.more ?? 0;
    const lines = [html];
    if (more) lines.push(`<i>It happened ${more} more time${more === 1 ? '' : 's'} since the last alert.</i>`);
    if (this.recent.length === max) lines.push('', `<i>That is ${max} alerts in an hour: no more for now. The rest is in the host's logs.</i>`);
    void this.notify(lines.join('\n')).catch(() => undefined);
    return true;
  }

  /** The start or the end of an outage: always told, whatever was sent before. */
  urgent(html: string): void {
    void this.notify(html).catch(() => undefined);
  }
}

/** Logged as an error, but not a problem of ours: a member blocked the bot, a button was tapped twice… */
const NOT_A_PROBLEM = [
  /bot was blocked by the user/i,
  /user is deactivated/i,
  /chat not found/i,
  /message is not modified/i,
  /query is too old/i,
  /message to edit not found/i,
  /ExperimentalWarning/,
];

/** One line for the owners from whatever was logged as an error (no stack, no page of HTML). */
export function errorLine(args: unknown[]): string {
  return args
    .map((a) => (a instanceof Error ? a.message : typeof a === 'string' ? a : JSON.stringify(a) ?? String(a)))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);
}

/** The alert for a logged error, or null when it is not a problem. The same error with other numbers is the same problem. */
export function errorAlert(args: unknown[]): { key: string; html: string } | null {
  const line = errorLine(args);
  if (!line || NOT_A_PROBLEM.some((re) => re.test(line))) return null;
  return { key: `error:${line.replace(/[0-9a-f]{8,}|\d+/gi, '#').slice(0, 60)}`, html: `⚠️ <b>Problem in the bot</b>\n${esc(line)}` };
}

/** From now on every error the bot logs also reaches the owners (see Alerter for how often). */
export function alertOnErrors(alerter: Alerter, log: { error: (...args: unknown[]) => void } = console): void {
  const original = log.error.bind(log);
  log.error = (...args: unknown[]) => {
    original(...args);
    try {
      const alert = errorAlert(args);
      if (alert) alerter.problem(alert.key, alert.html);
    } catch {
      // an alert must never break what was running
    }
  };
}

export interface DiskUsage {
  totalBytes: number;
  usedBytes: number;
  /** Whole percent used. */
  pct: number;
}

/** How full the disk that holds `path` is. Null where the system cannot say. */
export function diskUsage(path: string): DiskUsage | null {
  try {
    const s = statfsSync(path);
    const totalBytes = s.blocks * s.bsize;
    if (!totalBytes) return null;
    const usedBytes = totalBytes - s.bavail * s.bsize;
    return { totalBytes, usedBytes, pct: Math.round((usedBytes / totalBytes) * 100) };
  } catch {
    return null;
  }
}

export const gb = (bytes: number): string => (bytes / 1024 ** 3).toFixed(1);

/** The owners hear when the disk is 80% full and again at 90%: when it is full the bot cannot save. */
export function diskAlert(d: DiskUsage | null): { key: string; html: string } | null {
  if (!d || d.pct < 80) return null;
  const level = d.pct >= 90 ? 90 : 80;
  return {
    key: `disk:${level}`,
    html: [
      `${level === 90 ? '🚨' : '⚠️'} <b>Disk ${d.pct}% full</b> (${gb(d.usedBytes)} of ${gb(d.totalBytes)} GB)`,
      'When it is full the bot cannot save and stops sending.',
      'Enlarge it in Render: the service → Disks → bot-data.',
    ].join('\n'),
  };
}

/** What the owners read when saving stops working, and when it works again. */
export function storageAlert(state: 'down' | 'up', detail: string, d: DiskUsage | null): string {
  const disk = d ? `\nDisk: ${gb(d.usedBytes)} of ${gb(d.totalBytes)} GB used (${d.pct}%).` : '';
  return state === 'down'
    ? `🚨 <b>The bot cannot save</b>\nAll sending is stopped until saving works again. It is tried every 30 seconds.\nError: ${esc(detail)}${disk}`
    : `✅ <b>Saving works again</b>\nSending has resumed. It was stopped for ${esc(detail)}.${disk}`;
}
