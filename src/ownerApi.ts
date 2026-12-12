import type { AdminStats } from './core/adminStats.js';
import type { Activation } from './core/activation.js';
import type { Publisher } from './core/publisher.js';
import { STAGES, refreshFunnel } from './core/funnel.js';
import type { Repo } from './db/repo.js';
import { authorized } from './export.js';
import { cpuProfile } from './profile.js';
import type { ReadHandler, WebhookHandler } from './webhooks.js';

/**
 * The owners' way to follow and steer the bot from outside Telegram (`pnpm bot …`), since its
 * database lives on the host's disk and only the bot can read it. Every route needs
 * `Authorization: Bearer <EXPORT_TOKEN>`; without the token set, none of them exists.
 *
 *   GET  /owner/funnel            members in each funnel stage, who left, today's moves
 *   GET  /owner/guarantees        every guarantee: declined, sent (pick and result) or waiting
 *   GET  /owner/activity?hours=24who interacted, and with which buttons and commands
 *   GET  /owner/groups            size and record of each group
 *   GET  /owner/wave              a running activation wave, who is still waiting, open picks
 *   GET  /owner/overview          members, picks, revenue, Premium, and the pause switches
 *   GET  /owner/system?hours=24   every wave and broadcast (how many, how long, failures)
 *   GET  /owner/profile?seconds=20 where the processor time goes right now (function names only)
 *   POST /owner/switch            { name: 'sales' | 'picks', paused: boolean }
 *
 * Numbers only: no names, usernames or Telegram ids leave the bot. And nothing here sends a
 * message to a member: starting a wave or a broadcast stays in Telegram, in an owner's hands.
 */
export function ownerApi(
  token: string,
  deps: {
    repo: Repo;
    stats: AdminStats;
    publisher: Publisher;
    activation: () => Activation | undefined;
    botUsername: () => string;
    /** How full the disk with the database is (see core/alerts.ts). */
    disk?: () => { totalBytes: number; usedBytes: number; pct: number } | null;
  },
): { reads: Record<string, ReadHandler>; writes: Record<string, WebhookHandler> } {
  const { repo, stats, publisher } = deps;
  const guarded =
    (handler: (url: URL) => object | Promise<object>): ReadHandler =>
    async (url, headers) =>
      authorized(headers, token) ? { status: 200, body: { at: new Date().toISOString(), ...(await handler(url)) } } : { status: 401, body: { error: 'Unauthorized' } };
  const switches = () => ({ salesPaused: repo.flag('sales_paused'), picksPaused: repo.flag('publishing_paused') });

  return {
    reads: {
      '/owner/funnel': guarded(() => ({ stageNames: STAGES.map((s) => s.name), ...refreshFunnel(repo) })),
      // Stages 2 and up at the end of each day, worked back from the moves counted per day.
      '/owner/funnel-history': guarded((url) => ({ history: repo.funnelHistory(Math.min(90, Math.max(1, Number(url.searchParams.get('days')) || 30))) })),
      // Every real sale with the offer, the picks and the reminders the member was sent around it.
      '/owner/sales': guarded(() => ({ feedback: repo.feedbackSummary(), sales: repo.salesDetail() })),
      // Every guarantee: offered, declined, sent (which pick, its result) or still waiting for a pick.
      '/owner/guarantees': guarded(() => ({ guarantees: repo.guaranteeDetail() })),
      '/owner/activity': guarded((url) => {
        const hours = Math.min(24 * 30, Math.max(1, Number(url.searchParams.get('hours')) || 24));
        return { hours, ...repo.activity(new Date(Date.now() - hours * 3600_000)) };
      }),
      // Members by campaign tag (t.me/<bot>?start=<tag>), for tags that begin with ?prefix=.
      '/owner/sources': guarded((url) => {
        const prefix = (url.searchParams.get('prefix') ?? '').slice(0, 32);
        return { prefix, sources: repo.sources(prefix) };
      }),
      '/owner/groups': guarded(() => ({ groupSize: publisher.pace.groupSize, groups: repo.groupOverview(7) })),
      '/owner/wave': guarded(async () => {
        const activation = deps.activation();
        return {
          bot: deps.botUsername(),
          running: activation?.running ?? false,
          progress: activation?.progress ?? null,
          waiting: repo.activationCounts(deps.botUsername()),
          openPicks: activation ? (await activation.eligiblePicks().catch(() => [])).length : null,
        };
      }),
      '/owner/overview': guarded(() => ({ ...stats.overview(new Date()), pendingCheckouts: repo.pendingCheckouts().length, switches: switches() })),
      // Where the processor time goes, measured for a few seconds on the running bot.
      '/owner/profile': guarded((url) => cpuProfile(Math.min(60, Math.max(5, Number(url.searchParams.get('seconds')) || 20)))),
      '/owner/system': guarded((url) => {
        const hours = Math.min(24 * 30, Math.max(1, Number(url.searchParams.get('hours')) || 24));
        // The disk, and whether sending is stopped because the bot cannot save (since when, or null).
        const stopped = publisher.savingStoppedAt;
        return { hours, disk: deps.disk?.() ?? null, savingStoppedAt: stopped === null ? null : new Date(stopped).toISOString(), ...repo.systemRuns(new Date(Date.now() - hours * 3600_000)) };
      }),
    },
    writes: {
      '/owner/switch': async (raw, headers) => {
        if (!authorized(headers, token)) return { status: 401, body: { error: 'Unauthorized' } };
        let body: { name?: unknown; paused?: unknown };
        try {
          body = JSON.parse(raw.toString('utf8'));
        } catch {
          return { status: 400, body: { error: 'Body must be JSON' } };
        }
        const key = body.name === 'sales' ? 'sales_paused' : body.name === 'picks' ? 'publishing_paused' : null;
        if (!key || typeof body.paused !== 'boolean') return { status: 400, body: { error: 'Send { name: "sales" | "picks", paused: true | false }' } };
        repo.setMeta(key, body.paused ? '1' : '0');
        repo.logEvent(null, 'admin.switch', { key, paused: body.paused, by: 'owner-api' });
        return { status: 200, body: { switches: switches() } };
      },
    },
  };
}
