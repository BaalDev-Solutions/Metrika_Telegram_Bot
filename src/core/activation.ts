import type { Repo, Subscriber } from '../db/repo.js';
import type { Pick, PredictionEngine } from '../engine/types.js';
import type { Publisher } from './publisher.js';
import { activationPromo } from '../telegram/templates.js';

/** Picks each activated member gets right after the promo. */
export const ACTIVATION_PICKS = 3;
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
 * the promo (the intro clip with the owner's text and two buttons), then 3 open picks in
 * the member's own random order. They become members in Spanish: from then on they get
 * picks, results and offers like everybody. Each member is activated once.
 * A wave starts only with at least 3 picks that can be bet on, and stops if they run out.
 * Nothing runs by itself: an owner starts each wave with /activate.
 */
export class Activation {
  private runningSince: number | null = null;

  constructor(
    private readonly repo: Repo,
    private readonly publisher: Publisher,
    private readonly engine: PredictionEngine,
    /** Sends the promo (clip + caption + buttons) to a member; returns the message id. */
    private readonly sendPromo: (sub: Subscriber, caption: string) => Promise<number>,
  ) {}

  get running(): boolean {
    return this.runningSince !== null;
  }

  /** Picks that could go out right now. */
  async eligiblePicks(): Promise<Pick[]> {
    return this.publisher.eligible(await this.publisher.openPicks());
  }

  /** The promo as members would get it now (live record). */
  async promo(): Promise<string> {
    return activationPromo((await this.engine.getRecord?.().catch(() => null)) ?? null, 'es');
  }

  /** Sends the promo and 3 picks to every pending member of `bot` seen in the last `days` (null = all). */
  async run(bot: string, days: number | null, now: () => number = Date.now): Promise<ActivationReport> {
    if (this.running) throw new Error('A wave is already running');
    this.runningSince = now();
    const members = this.repo.pendingActivation(bot, days);
    const report: ActivationReport = { planned: members.length, sent: 0, blocked: 0, failed: 0, picks: 0 };
    try {
      // New picks first become publications for everybody, so the activated get the same posts and results.
      await this.publisher.publishLatest().catch(() => undefined);
      await this.publisher.publishMissed().catch(() => undefined);
      let raw = await this.publisher.openPicks();
      let caption = await this.promo();
      let fetchedAt = now();
      for (const m of members) {
        if (now() - fetchedAt > REFRESH_MS) {
          // A batch that arrives mid-wave is first published for everybody, as the regular check does.
          await this.publisher.publishLatest().catch(() => undefined);
          await this.publisher.publishMissed().catch(() => undefined);
          raw = await this.publisher.openPicks().catch(() => raw);
          caption = await this.promo();
          fetchedAt = now();
        }
        // Only picks already published for everybody: a pick first sent here would never reach the others.
        const picks = this.publisher.eligible(raw, now()).filter((p) => this.repo.getPublicationByPick(p.id)?.audience === 'all');
        if (picks.length < ACTIVATION_PICKS) {
          report.stopped = `only ${picks.length} pick${picks.length === 1 ? '' : 's'} can be bet on now; run it again after the next batch`;
          break;
        }
        const sub = this.repo.getSubscriberById(m.id);
        // They may have pressed Start or blocked the bot since the wave began.
        if (!sub || sub.language || sub.activated_at || sub.status !== 'active' || sub.banned) continue;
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
          continue;
        }
        this.repo.setLanguage(sub.id, 'es');
        const sent = await this.publisher.sendWelcomePicks(this.repo.getSubscriberById(sub.id)!, ACTIVATION_PICKS, picks, { activation: true });
        this.repo.logEvent(sub.id, 'activation.sent', { picks: sent.length, source: sub.source });
        report.sent++;
        report.picks += sent.length;
      }
      return report;
    } finally {
      this.runningSince = null;
    }
  }
}
