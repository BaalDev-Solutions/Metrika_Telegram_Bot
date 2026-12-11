import type { Repo, Subscriber } from '../db/repo.js';
import type { Pick, PredictionEngine } from '../engine/types.js';
import type { Publisher } from './publisher.js';
import { activationPromo } from '../telegram/templates.js';
import { pool } from './pool.js';

/** Picks each activated member gets right after the promo. */
export const ACTIVATION_PICKS = 2;
/** How often the open picks and the record are fetched again during a wave. */
const REFRESH_MS = 2 * 60_000;

export interface ActivationReport {
  /** Members in the wave when it started. */
  planned: number;
  /** Got the promo (and their picks). */
  sent: number;
  /** Had blocked the bot or deleted their account: marked blocked, never tried again. */
  blocked: number;
  /** Could not be reached for another reason: left pending for a later wave. */
  failed: number;
  /** Picks sent in total. */
  picks: number;
  /** Why the wave ended before everyone was reached, if it did. */
  stopped?: string;
}

/**
 * Turns members imported from ManyChat into members of the bot, one wave at a time:
 * the promo (the intro clip with the owner's text and two buttons), then 3 open picks,
 * the same for each group of the wave (see Publisher's groups). They become members in Spanish: from then on they get
 * picks, results and offers like everybody. Each member is activated once.
 * A wave starts only with at least ACTIVATION_PICKS (2) picks that can be bet on, and stops if they run out.
 * Nothing runs by itself: an owner starts each wave with /activate.
 */
/** A progress line in the log every this many members, so a wave can be followed from Render. */
const LOG_EVERY = 500;

export class Activation {
  private runningSince: number | null = null;
  /** The wave running now, as it goes (members done so far, activated, blocked, failed, picks). */
  private current: (ActivationReport & { done: number }) | null = null;

  constructor(
    private readonly repo: Repo,
    private readonly publisher: Publisher,
    private readonly engine: PredictionEngine,
    /** Sends the promo (clip + caption + buttons) to a member; returns the message id. */
    private readonly sendPromo: (sub: Subscriber, caption: string) => Promise<number>,
    /** Members served at the same time (see pool). */
    private readonly concurrency = 25,
  ) {}

  get running(): boolean {
    return this.runningSince !== null;
  }

  /** How far the running wave is, or null when none runs. */
  get progress(): (ActivationReport & { done: number }) | null {
    return this.current ? { ...this.current } : null;
  }

  /** Picks that could go out right now. */
  async eligiblePicks(): Promise<Pick[]> {
    return this.publisher.eligible(await this.publisher.openPicks());
  }

  /** The promo as members would get it now (live record). */
  async promo(): Promise<string> {
    return activationPromo((await this.engine.getRecord?.().catch(() => null)) ?? null, 'es');
  }

  /** One member: the promo, then their group's picks (in the order given). Counts the outcome in `report`. */
  private async activate(id: number, caption: string, picks: Pick[], group: number, report: ActivationReport): Promise<void> {
    const sub = this.repo.getSubscriberById(id);
    // They may have pressed Start or blocked the bot since the wave began.
    if (!sub || sub.language || sub.activated_at || sub.status !== 'active' || sub.banned) return;
    this.repo.setActivated(sub.id); // before sending: a crash must never send the promo twice
    const ok = await this.publisher.deliver(sub, null, 'text', () => this.sendPromo(sub, caption), { what: 'activation' });
    if (!ok) {
      const error = this.repo.userEvents(sub.id, 1)[0]?.data ?? ''; // the send.failed just logged
      if (/chat not found|user is deactivated/i.test(error)) this.repo.setBlocked(sub.id);
      if (this.repo.getSubscriberById(sub.id)?.status === 'blocked') report.blocked++;
      else {
        this.repo.setActivated(sub.id, false); // a passing failure: they stay pending
        report.failed++;
      }
      return;
    }
    this.repo.setLanguage(sub.id, 'es');
    const sent = await this.publisher.sendWelcomePicks(this.repo.getSubscriberById(sub.id)!, ACTIVATION_PICKS, picks, { activation: true, group }, true);
    this.repo.logEvent(sub.id, 'activation.sent', { picks: sent.length, source: sub.source, group });
    report.sent++;
    report.picks += sent.length;
  }

  /** Sends the promo and ACTIVATION_PICKS picks to every pending member of `bot` seen in the last `days` (null = all). */
  async run(bot: string, days: number | null, now: () => number = Date.now): Promise<ActivationReport> {
    if (this.running) throw new Error('A wave is already running');
    this.runningSince = now();
    const members = this.repo.pendingActivation(bot, days);
    const report: ActivationReport & { done: number } = { planned: members.length, done: 0, sent: 0, blocked: 0, failed: 0, picks: 0 };
    this.current = report;
    const log = () =>
      console.log(`activation @${bot}: ${report.done}/${report.planned} · activated ${report.sent} · blocked ${report.blocked} · failed ${report.failed} · picks ${report.picks}${report.stopped ? ` · stopped: ${report.stopped}` : ''}`);
    console.log(`activation @${bot}: wave of ${members.length} started (${days === null ? 'everyone' : `seen in the last ${days} days`})`);
    try {
      // New picks first become publications for everybody, so the activated get the same posts and
      // results. Only stored here: the catch-up that runs every minute sends them to the others.
      const register = async () => {
        await this.publisher.publishLatest({ send: false }).catch(() => undefined);
        await this.publisher.publishMissed({ send: false }).catch(() => undefined);
      };
      await register();
      let raw = await this.publisher.openPicks();
      let caption = await this.promo();
      let fetchedAt = now();
      let refreshing: Promise<void> | null = null;
      const refresh = async () => {
        await register(); // a batch that arrives mid-wave
        raw = await this.publisher.openPicks().catch(() => raw);
        caption = await this.promo();
        fetchedAt = now();
      };
      // By group, like every batch: the wave is cut into groups in its own order (most recently
      // active first), everyone in a group gets the same picks, and each group's picks are chosen
      // when its turn starts, among those that leave time to bet after the turn ends.
      const pace = this.publisher.pace;
      const size = pace.groupSize || members.length || 1;
      const turnMs = ((size * (1 + ACTIVATION_PICKS)) / pace.perSecond) * 1000;
      const orders = new Map<number, string[]>();
      const picksFor = (group: number, eligible: Pick[]): Pick[] => {
        let order = orders.get(group);
        if (!order) {
          const byKickoff = [...eligible].sort((a, b) => Date.parse(a.kickoffAt) - Date.parse(b.kickoffAt) || a.id.localeCompare(b.id));
          const turn = group % byKickoff.length;
          const rotated = [...byKickoff.slice(turn), ...byKickoff.slice(0, turn)]; // each group starts one pick further
          const end = now() + turnMs;
          const safe = rotated.filter((p) => Date.parse(p.kickoffAt) >= end + pace.leadMs);
          order = [...safe, ...rotated.filter((p) => !safe.includes(p))].map((p) => p.id);
          orders.set(group, order);
          console.log(`activation @${bot}: group ${group + 1} gets ${order.slice(0, ACTIVATION_PICKS).join(', ')}`);
        }
        const open = new Map(eligible.map((p) => [p.id, p]));
        // The group's order first (what is still open of it), then anything that arrived since.
        return [...order.filter((id) => open.has(id)).map((id) => open.get(id)!), ...eligible.filter((p) => !order!.includes(p.id))];
      };
      // Many members at the same time: Telegram takes one message a second per chat, so one member
      // at a time would mean about three seconds each, two days for 57,000.
      await pool(
        members.map((m, i) => ({ id: m.id, group: Math.floor(i / size) })),
        this.concurrency,
        async (m) => {
          if (now() - fetchedAt > REFRESH_MS && !refreshing) {
            refreshing = refresh().finally(() => {
              refreshing = null;
            });
          }
          if (refreshing) await refreshing;
          if (report.stopped) return;
          if (!this.publisher.storageOk()) {
            report.stopped = 'the bot cannot save: nothing is sent until it can';
            return;
          }
          // Only picks already published for everybody: a pick first sent here would never reach the others.
          const picks = this.publisher.eligible(raw, now()).filter((p) => this.repo.getPublicationByPick(p.id)?.audience === 'all');
          if (picks.length < ACTIVATION_PICKS) {
            report.stopped = `only ${picks.length} pick${picks.length === 1 ? '' : 's'} can be bet on now; run it again after the next batch`;
            return;
          }
          await this.activate(m.id, caption, picksFor(m.group, picks), m.group + 1, report);
          report.done++;
          if (report.done % LOG_EVERY === 0) log();
        },
        () => !!report.stopped,
      );
      log();
      // How the wave went, kept for analytics.
      this.repo.logEvent(null, 'system.wave', { bot, days, planned: report.planned, done: report.done, activated: report.sent, blocked: report.blocked, failed: report.failed, picks: report.picks, seconds: Math.round((now() - (this.runningSince ?? now())) / 1000), stopped: report.stopped ?? null });
      this.publisher.regroup(); // the newly activated join the groups for the next batch
      const { done: _done, ...final } = report;
      return final;
    } finally {
      this.runningSince = null;
      this.current = null;
    }
  }
}
