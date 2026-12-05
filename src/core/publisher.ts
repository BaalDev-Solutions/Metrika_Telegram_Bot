import type { Offer, Repo, Publication, Subscriber } from '../db/repo.js';
import type { CheckoutButton } from '../payments/index.js';
import type { Product } from './products.js';
import type { Pick, PredictionEngine, Resolution } from '../engine/types.js';
import { selectPicks } from './selection.js';
import { computeStats, type Stats } from './stats.js';

/**
 * Channel-neutral sender. The Telegram module implements it; a Telegram channel
 * or X destination would implement the same interface later.
 */
export interface SummaryRow {
  publicationId: number;
  pick: Pick;
  status: Publication['status'];
}

export interface OfferContext {
  /** Current win run that triggered the offer. */
  run: number;
  /** Real number of purchases of this offer so far. */
  taken: number;
  checkout: CheckoutButton;
  /** Price shown to this user (price test). */
  price: number;
  /** Headline chosen by the offer-copy test; {run} already filled. */
  headline?: string;
  /** Usual price shown struck through (only when it is a price really charged). */
  referencePrice?: number;
}

export interface Sender {
  /** Returns the message id of the post, used later to reply with the result. `product` is set for paid picks. */
  sendPick(sub: Subscriber, pick: Pick, product?: Product): Promise<number>;
  sendResult(sub: Subscriber, replyTo: number, pick: Pick, status: Resolution['status'], stats: Stats, product?: Product): Promise<number>;
  sendSummary(sub: Subscriber, window: SummaryRow[], stats: Stats): Promise<number>;
  sendOffer(sub: Subscriber, offer: Offer, product: Product, ctx: OfferContext): Promise<number>;
  /** An image (PNG) with an HTML caption. */
  sendImage(sub: Subscriber, png: Buffer, caption: string): Promise<number>;
  sendText(sub: Subscriber, html: string, buttons?: Array<{ text: string; data?: string; url?: string }>): Promise<number>;
}

/** Notified after a pick is resolved and its replies are sent (used by Sales). */
export interface ResolutionListener {
  onResolved(e: { publication: Publication; status: Resolution['status']; subscriberIds: number[]; stats: Stats }): Promise<void>;
}

export interface PublisherSettings {
  minOdds: number;
  picksPerBatch: number;
  minLeadMinutes: number;
  summaryMinRun: number;
  summaryWindow: number;
}

export interface PublishReport {
  batchId: string | null;
  skipped?: string;
  selected: Pick[];
  deliveries: number;
  errors: number;
}

export class Publisher {
  constructor(
    private readonly repo: Repo,
    private readonly engine: PredictionEngine,
    private sender: Sender,
    private readonly settings: PublisherSettings,
  ) {}

  private listener?: ResolutionListener;

  setSender(sender: Sender): void {
    this.sender = sender;
  }

  setListener(listener: ResolutionListener): void {
    this.listener = listener;
  }

  /** Product lookup for paid publications, injected to avoid a circular import. */
  productOf: (id: string) => Product | undefined = () => undefined;

  /** Publish the latest batch to every active subscriber. Safe to call repeatedly. */
  async publishLatest(opts: { count?: number } = {}): Promise<PublishReport> {
    const batch = await this.engine.getLatestBatch();
    if (!batch) return { batchId: null, skipped: 'no batch available', selected: [], deliveries: 0, errors: 0 };
    if (this.repo.batchPublished(batch.id)) {
      return { batchId: batch.id, skipped: 'batch already published', selected: [], deliveries: 0, errors: 0 };
    }

    const selected = selectPicks(batch.picks, {
      minOdds: this.settings.minOdds,
      count: opts.count ?? this.settings.picksPerBatch,
      minLeadMinutes: this.settings.minLeadMinutes,
    });
    this.repo.markBatchPublished(batch.id, this.engine.name, batch.generatedAt);

    const subs = this.repo.activeSubscribers();
    let deliveries = 0;
    let errors = 0;
    for (const pick of selected) {
      const publicationId = this.repo.insertPublication(pick, batch.id);
      for (const sub of subs) {
        const ok = await this.deliver(sub, publicationId, 'pick', () => this.sender.sendPick(sub, pick));
        ok ? deliveries++ : errors++;
      }
    }
    return { batchId: batch.id, selected, deliveries, errors };
  }

  /**
   * Testing with a real engine: send this user the best pick of the latest batch that they
   * have not received yet (it keeps the rules: odds, kickoff, expiresAt). Returns the pick or null.
   */
  async sendNextPickTo(sub: Subscriber): Promise<Pick | null> {
    const batch = await this.engine.getLatestBatch();
    if (!batch) return null;
    const ranked = selectPicks(batch.picks, {
      minOdds: this.settings.minOdds,
      count: batch.picks.length,
      minLeadMinutes: this.settings.minLeadMinutes,
    });
    for (const pick of ranked) {
      const pub = this.repo.getPublicationByPick(pick.id);
      if (pub && (pub.status !== 'open' || this.repo.pickMessageId(pub.id, sub.id))) continue; // already theirs or resolved
      const publicationId = pub?.id ?? this.repo.insertPublication(pick, batch.id);
      await this.deliver(sub, publicationId, 'pick', () => this.sender.sendPick(sub, pick));
      return pick;
    }
    return null;
  }

  /**
   * Apply a result for one pick: it may be a published pick, a leg of one or more combos,
   * or (in simulation) a whole combo. Replies to every post, maybe posts each user's summary.
   */
  async resolve(res: Resolution): Promise<{ replies: number; summarySent: boolean } | null> {
    const combos = new Set(this.repo.setLegStatus(res.pickId, res.status));
    const pub = this.repo.getPublicationByPick(res.pickId);
    let out: { replies: number; summarySent: boolean } | null = null;
    if (pub && pub.status === 'open') {
      const snap = JSON.parse(pub.snapshot) as Pick;
      if (snap.legs?.length) {
        // Simulation on a whole combo: win = every leg won; loss = first leg lost, the rest won.
        snap.legs.forEach((l, i) =>
          this.repo.setLegStatus(l.id, res.status === 'lost' ? (i === 0 ? 'lost' : 'won') : res.status),
        );
        combos.add(pub.id);
      } else {
        out = await this.resolvePublication(pub, res.status, res.score);
      }
    }
    for (const id of combos) {
      const r = await this.finishComboIfSettled(id);
      if (r) out = { replies: (out?.replies ?? 0) + r.replies, summarySent: (out?.summarySent ?? false) || r.summarySent };
    }
    return out;
  }

  /** A combo is settled when every leg has a result: any loss → lost, all void → void, else won. */
  private async finishComboIfSettled(publicationId: number): Promise<{ replies: number; summarySent: boolean } | null> {
    const pub = this.repo.getPublication(publicationId);
    if (!pub || pub.status !== 'open') return null;
    const legs = this.repo.legStatuses(pub.id);
    const statuses = [...legs.values()];
    if (statuses.length === 0 || statuses.includes('open')) return null;
    const status = statuses.includes('lost') ? 'lost' : statuses.every((x) => x === 'void') ? 'void' : 'won';
    const snap = JSON.parse(pub.snapshot) as Pick;
    const pick: Pick = { ...snap, legs: snap.legs?.map((l) => ({ ...l, status: (legs.get(l.id) ?? 'open') as Pick['status'] })) };
    return this.resolvePublication(pub, status, undefined, pick);
  }

  private async resolvePublication(
    pub: Publication,
    status: Resolution['status'],
    score?: string,
    pickOverride?: Pick,
  ): Promise<{ replies: number; summarySent: boolean }> {
    this.repo.resolvePublication(pub.id, status, score ?? null);
    const pick = pickOverride ?? { ...(JSON.parse(pub.snapshot) as Pick), score };
    const isFree = pub.product === 'free';
    const product = isFree ? undefined : this.productOf(pub.product);

    let replies = 0;
    let summarySent = false;
    const subscriberIds: number[] = [];
    for (const d of this.repo.pickDeliveries(pub.id)) {
      if (d.status !== 'active') continue;
      const sub = this.repo.getSubscriber(d.external_id)!;
      subscriberIds.push(sub.id);
      // Every user sees their own record: everything they received, free and paid.
      const stats = this.userStats(sub.id);
      const ok = await this.deliver(sub, pub.id, 'result', () => this.sender.sendResult(sub, d.message_id!, pick, status, stats, product));
      if (ok) replies++;
      if (await this.maybeSendUserSummary(sub)) summarySent = true;
    }
    const resolved = { ...pub, status, product: pub.product };
    await this.listener?.onResolved({ publication: resolved, status, subscriberIds, stats: this.stats() });
    return { replies, summarySent };
  }

  /** Poll the engine for results of open publications (fallback for missed webhooks). */
  async pollResults(): Promise<number> {
    let resolved = 0;
    const targets = [
      ...this.repo.openPublications().filter((p) => !p.pick_id.startsWith('cmb-')),
      ...this.repo.openLegs().map((id) => ({ pick_id: id })), // legs of open combos
    ];
    const seen = new Set<string>();
    for (const pub of targets) {
      if (seen.has(pub.pick_id)) continue;
      seen.add(pub.pick_id);
      // Picks from the local mock engine cannot be looked up in a real engine.
      if (this.engine.name !== 'mock' && pub.pick_id.startsWith('mock-')) continue;
      try {
        const pick = await this.engine.getPick(pub.pick_id);
        if (pick && (pick.status === 'won' || pick.status === 'lost' || pick.status === 'void')) {
          await this.resolve({ pickId: pick.id, status: pick.status, score: pick.score });
          resolved++;
        }
      } catch (e) {
        const status = (e as { status?: number }).status;
        console.error(`poll ${pub.pick_id} failed`, e instanceof Error ? e.message : e);
        if (status === 429 || status === 503) break; // rate limited: try again next round
      }
    }
    return resolved;
  }

  /** Record of all free picks published (for a public channel later). Users see userStats(). */
  stats(): Stats {
    const window = computeStats(this.repo.resolved(this.settings.summaryWindow));
    const all = computeStats(this.repo.resolved(500));
    return { ...window, run: all.run, best: all.best };
  }

  /** A user's own record: the free picks they received. */
  userStats(subscriberId: number): Stats {
    const window = computeStats(this.repo.userResolved(subscriberId, this.settings.summaryWindow));
    const all = computeStats(this.repo.userResolved(subscriberId, 500));
    return { ...window, run: all.run, best: all.best };
  }

  /** Post a user's own summary when their win run reaches the threshold, once per window. */
  async maybeSendUserSummary(sub: Subscriber, force = false): Promise<boolean> {
    const resolved = this.repo.userResolved(sub.id, this.settings.summaryWindow);
    if (resolved.length === 0) return false;
    const stats = this.userStats(sub.id);
    const dest = `user:${sub.id}`;
    if (!force && stats.run < this.settings.summaryMinRun) return false;
    if (!force && this.repo.summarySent(resolved[0]!.id, dest)) return false;
    const window = resolved
      .slice()
      .reverse()
      .map((p) => ({ publicationId: p.id, pick: JSON.parse(p.snapshot) as Pick, status: p.status }));
    await this.deliver(sub, null, 'summary', () => this.sender.sendSummary(sub, window, stats));
    this.repo.insertSummary(resolved[0]!.id, stats.wins, stats.total, dest);
    return true;
  }

  async deliver(
    sub: Subscriber,
    publicationId: number | null,
    kind: 'pick' | 'result' | 'summary' | 'offer' | 'text',
    send: () => Promise<number>,
  ): Promise<boolean> {
    try {
      const messageId = await send();
      this.repo.insertDelivery({ publication_id: publicationId, subscriber_id: sub.id, kind, message_id: messageId });
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.repo.insertDelivery({ publication_id: publicationId, subscriber_id: sub.id, kind, message_id: null, error: message });
      // 403 = the user blocked the bot: stop sending to them.
      if (message.includes('403')) this.repo.setBlocked(sub.id);
      return false;
    }
  }
}
