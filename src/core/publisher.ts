import type { Offer, Repo, Publication, Subscriber } from '../db/repo.js';
import type { CheckoutButton } from '../payments/index.js';
import type { Product } from './products.js';
import type { Plan } from './plans.js';
import type { Pick, PredictionEngine, Resolution } from '../engine/types.js';
import { memberOrder, selectPicks } from './selection.js';
import { pool } from './pool.js';
import { computeStats, streakWindow, type Stats } from './stats.js';
import { resultUnits } from './units.js';

/**
 * Channel-neutral sender. The Telegram module implements it; a Telegram channel
 * or X destination would implement the same interface later.
 */
export interface SummaryRow {
  publicationId: number;
  pick: Pick;
  status: Publication['status'];
  /** Sent as a STAKE 10 product: the row shows stake 10, not Metrika's own stake. */
  stake10?: boolean;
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
  /** Odds of the pick (or combo) reserved for this user: the image's hero. */
  odds?: number;
  /** Number of selections, for combos. */
  legs?: number;
  /** The user's own record when the offer is made (wins / total, current run). */
  record?: { wins: number; total: number; run: number };
}

export interface Sender {
  /** Returns the message id of the post, used later to reply with the result. `product` is set for paid picks. */
  sendPick(sub: Subscriber, pick: Pick, product?: Product): Promise<number>;
  sendResult(sub: Subscriber, replyTo: number, pick: Pick, status: Resolution['status'], stats: Stats, product?: Product): Promise<number>;
  sendSummary(sub: Subscriber, window: SummaryRow[], stats: Stats): Promise<number>;
  sendOffer(sub: Subscriber, offer: Offer, product: Product, ctx: OfferContext): Promise<number>;
  /** An image (PNG) with an HTML caption. */
  /** `cacheKey`: same key = same image, so it is uploaded to Telegram only once. */
  sendImage(sub: Subscriber, png: Buffer, caption: string, cacheKey?: string): Promise<number>;
  /** The Premium plans (or the current subscription) with a pay button per plan. */
  sendPlans(sub: Subscriber, view: PlansView): Promise<number>;
  /** An image (or just text when null) with the share options for the member's invite link. */
  sendShareable(sub: Subscriber, png: Buffer | null, caption: string, shareText: string, cacheKey?: string): Promise<number>;
  sendText(sub: Subscriber, html: string, buttons?: Array<{ text: string; data?: string; url?: string }>): Promise<number>;
}

export interface PlansView {
  /** Why it is shown: asked by the user, the plan ended, or after activation. */
  reason: 'menu' | 'ended';
  /** Active subscription end (ISO), if any. */
  activeUntil?: string;
  /** Premium is active and renews automatically: the plan, next charge and whether the last one failed. */
  renewing?: { plan: Plan; nextCharge: string; pastDue: boolean };
  /** Plans to buy. Empty while Premium is active (status only: no checkout is created just to look). */
  plans: Array<{ plan: Plan; offerId: number; checkout: CheckoutButton }>;
}

/**
 * Public results channel: the showcase. Every free pick is posted there with a button to
 * the bot, and its result is posted as a reply. Optional: the bot works without one.
 */
export interface ChannelSender {
  postPick(pick: Pick): Promise<number>;
  postResult(replyTo: number, pick: Pick, status: Resolution['status'], stats: Stats): Promise<number>;
}

/** Notified after a pick is resolved and its replies are sent (used by Sales). */
export interface ResolutionListener {
  onResolved(e: { publication: Publication; status: Resolution['status']; subscriberIds: number[]; stats: Stats }): Promise<void>;
}

/** Details of a pick for the event log. */
export function pickMeta(pick: Pick, product: string): Record<string, unknown> {
  return {
    product,
    pickId: pick.id,
    odds: pick.odds,
    confidence: pick.confidence,
    league: pick.league,
    market: pick.marketFamily ?? pick.market,
    legs: pick.legs?.length,
    kickoffAt: pick.kickoffAt,
  };
}

type OwedResult = { publication: Publication; subscriberId: number; messageId: number };

export interface PublisherSettings {
  minOdds: number;
  picksPerBatch: number;
  minLeadMinutes: number;
  summaryMinRun: number;
  summaryWindow: number;
  /** Most regular picks a Premium subscriber gets per day. */
  premiumDailyCap?: number;
  /**
   * A lost result is never left as the last message: it waits for a win, a draw or a new
   * pick to follow it, at most this many hours. Not set = losses are sent at once.
   */
  lossHoldHours?: number;
  /**
   * Rationing of free picks for members without Premium. No free pick while a paid pick of
   * theirs (STAKE 10 and the others) is open or waiting to be delivered; never more than
   * `maxOpen` free picks without a result; with `waitForResults`, none while any is still open;
   * with `perDay`, never more than that many free picks in one day (UTC), however many batches
   * arrive (owner, 2026-12-11: two a day). Not set = no limits.
   */
  freeLimits?: { maxOpen: number; waitForResults: boolean; perDay?: number };
  /**
   * Random share: every pick of a batch is treated as equally good, and each member without
   * Premium gets `picksPerBatch` of them chosen at random, a different set per member.
   * Not set = the same top picks (by confidence) for everybody.
   */
  randomPerMember?: boolean;
  /**
   * Members served at the same time in a broadcast (picks, results). Telegram takes one message
   * a second per chat, so speed comes from serving many members at once. Default 25.
   */
  concurrency?: number;
  /**
   * Picks by group: members are split into groups of this size by priority (Premium, buyers, most
   * recently active), everyone in a group gets the same `picksPerBatch` picks of a batch, and a group
   * sent later gets picks that start later. Needs `randomPerMember`. Not set = a different set per member.
   */
  groupSize?: number;
  /** Messages a second the bot sends (to work out when each group's turn comes). Default 25. */
  sendRate?: number;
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
  /** Broadcasts run one after another: two at once would send the same pick or result twice. */
  private picksQueue: Promise<unknown> = Promise.resolve();
  private resultsQueue: Promise<unknown> = Promise.resolve();
  /** Pick sends to one member go one at a time, whatever the path (broadcast, welcome picks), so the limits are checked on what really arrived. */
  private memberLocks = new Map<number, Promise<unknown>>();
  /** Result replies being sent right now ("publication:subscriber"), so no path sends one twice. */
  private sendingResults = new Set<string>();
  private channel?: ChannelSender;
  /** After a failed channel post, nothing is tried again before this time. */
  private channelRetryAt = 0;

  setChannel(channel: ChannelSender | undefined): void {
    this.channel = channel;
  }

  setSender(sender: Sender): void {
    this.sender = sender;
  }

  setListener(listener: ResolutionListener): void {
    this.listener = listener;
  }

  /** Product lookup for paid publications, injected to avoid a circular import. */
  productOf: (id: string) => Product | undefined = () => undefined;

  /**
   * Publish the latest batch to every active subscriber. Safe to call repeatedly: the
   * picks are stored first, then sent; anything not sent (crash, restart, error) is
   * picked up again by sendOwedPicks(). With `send: false` they are only stored.
   */
  async publishLatest(opts: { count?: number; send?: boolean } = {}): Promise<PublishReport> {
    if (this.repo.flag('publishing_paused')) return { batchId: null, skipped: 'publishing is paused', selected: [], deliveries: 0, errors: 0 };
    const batch = await this.engine.getLatestBatch();
    if (!batch) return { batchId: null, skipped: 'no batch available', selected: [], deliveries: 0, errors: 0 };
    if (this.repo.batchPublished(batch.id)) {
      return { batchId: batch.id, skipped: 'batch already published', selected: [], deliveries: 0, errors: 0 };
    }

    // Every pick that passes the rules, best first: the top ones go to everybody, the rest
    // are Premium extras (subscribers get them all, up to their daily cap).
    const ranked = selectPicks(batch.picks, {
      minOdds: this.settings.minOdds,
      count: batch.picks.length,
      minLeadMinutes: this.settings.minLeadMinutes,
    });
    const freeCount = opts.count ?? this.settings.picksPerBatch;
    const selected = ranked.slice(0, freeCount);
    ranked.forEach((pick, i) => {
      if (!this.repo.getPublicationByPick(pick.id)) this.repo.insertPublication(pick, batch.id, 'free', this.settings.randomPerMember || i < freeCount ? 'all' : 'premium');
    });
    this.repo.markBatchPublished(batch.id, this.engine.name, batch.generatedAt);
    this.regroup(); // a new batch: the groups take in who bought and who was active since the last one
    // `send: false` only stores the picks: the catch-up that runs every minute sends them.
    const { deliveries, errors } = opts.send === false ? { deliveries: 0, errors: 0 } : await this.sendOwedPicks();
    return { batchId: batch.id, selected, deliveries, errors };
  }

  /**
   * Open picks from earlier batches that were never published: the bot was off, or a newer
   * batch replaced theirs before the next check. Same rules as a normal batch, counted per
   * batch: best first, to everybody until that batch has its free picks, the rest as
   * Premium extras. Run it after publishLatest(), never at the same time.
   */
  async publishMissed(opts: { send?: boolean } = {}): Promise<{ published: Pick[]; deliveries: number; errors: number }> {
    const none = { published: [], deliveries: 0, errors: 0 };
    if (!this.engine.getOpenPicks || this.repo.flag('publishing_paused')) return none;
    const open = await this.engine.getOpenPicks();
    const missed = selectPicks(
      open.filter((p) => !this.repo.getPublicationByPick(p.id)),
      { minOdds: this.settings.minOdds, count: open.length, minLeadMinutes: this.settings.minLeadMinutes },
    );
    if (missed.length === 0) return none;
    for (const pick of missed) {
      const batchId = pick.batchId ?? 'earlier';
      this.repo.ensureBatch(batchId, this.engine.name);
      const free = this.settings.randomPerMember || this.repo.freePicksInBatch(batchId) < this.settings.picksPerBatch;
      this.repo.insertPublication(pick, batchId, 'free', free ? 'all' : 'premium');
    }
    return { published: missed, ...(opts.send === false ? { deliveries: 0, errors: 0 } : await this.sendOwedPicks()) };
  }

  /** How the bot sends, for whoever plans a long send: members per group (0 = no groups), messages a second, time left to bet. */
  get pace(): { groupSize: number; perSecond: number; leadMs: number } {
    return { groupSize: this.settings.groupSize ?? 0, perSecond: this.settings.sendRate ?? 25, leadMs: this.settings.minLeadMinutes * 60_000 };
  }

  /** Splits the members into groups again (see PublisherSettings.groupSize). Returns the number of groups; 0 = no groups. */
  regroup(): number {
    return this.settings.groupSize && this.settings.randomPerMember ? this.repo.regroup(this.settings.groupSize) : 0;
  }

  /**
   * Sends every broadcast pick still owed to a subscriber (skips picks that can no longer be bet on).
   * One run at a time: a call made while another runs waits for it and then looks again, so a
   * long broadcast and the catch-up never send the same pick twice.
   */
  sendOwedPicks(): Promise<{ deliveries: number; errors: number }> {
    const run = this.picksQueue.then(() => this.sendOwedPicksNow());
    this.picksQueue = run.catch(() => undefined);
    return run;
  }

  private async sendOwedPicksNow(): Promise<{ deliveries: number; errors: number }> {
    let deliveries = 0;
    let errors = 0;
    if (this.repo.flag('publishing_paused')) return { deliveries, errors }; // admin switch; results are still sent
    if (!this.readyToSend()) return { deliveries, errors }; // the bot cannot save: nothing goes out
    const rows = this.repo.owedPicks(
      this.settings.premiumDailyCap ?? 10,
      new Date(),
      this.settings.freeLimits,
      this.settings.randomPerMember ? this.settings.picksPerBatch : undefined,
      this.settings.groupSize ? { perSecond: this.settings.sendRate ?? 25, leadMs: this.settings.minLeadMinutes * 60_000 } : undefined,
    );
    if (rows.length === 0) return { deliveries, errors };
    // One list per member (their picks go one after another), many members at the same time.
    const byMember = new Map<number, typeof rows>();
    for (const r of rows) {
      const list = byMember.get(r.subscriberId);
      if (list) list.push(r);
      else byMember.set(r.subscriberId, [r]);
    }
    // A broadcast to tens of thousands takes a long time (Telegram allows about 30 messages a second),
    // and whoever is last has the least time to bet: Premium first, then group by group (the groups are
    // made by priority, and each group's picks were chosen for its turn), then the most recently active.
    const now = new Date();
    const rank = new Map<number, [number, number, number]>();
    for (const [id, list] of byMember) {
      const seen = Date.parse(list[0]!.seen.replace(' ', 'T') + 'Z') || 0;
      rank.set(id, [this.repo.activeSubscription(id, now) ? 0 : 1, list[0]!.grp ?? Number.MAX_SAFE_INTEGER, -seen]);
    }
    const order = [...byMember.entries()]
      .sort((a, b) => {
        const [x, y] = [rank.get(a[0])!, rank.get(b[0])!];
        return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
      })
      .map(([, list]) => list);
    const snapshots = new Map<number, Pick>();
    const started = Date.now();
    await pool(order, this.settings.concurrency ?? 25, async (list) => {
      for (const { publication, subscriberId } of list) {
        let pick = snapshots.get(publication.id);
        if (!pick) snapshots.set(publication.id, (pick = JSON.parse(publication.snapshot) as Pick));
        if (Date.parse(pick.expiresAt ?? pick.kickoffAt) <= Date.now()) continue; // started while the broadcast was running
        const ok = await this.locked(subscriberId, async () => {
          const subscriber = this.stillOwed(publication, subscriberId);
          return subscriber ? this.deliver(subscriber, publication.id, 'pick', () => this.sender.sendPick(subscriber, pick!), pickMeta(pick!, 'free')) : null;
        });
        if (ok === null) continue;
        if (this.storageDownAt !== null) return; // saving just failed: the run ends here
        ok ? deliveries++ : errors++;
      }
    }, () => this.storageDownAt !== null);
    const seconds = Math.round((Date.now() - started) / 1000);
    if (order.length >= 500) console.log(`picks broadcast: ${deliveries} sent, ${errors} failed, ${order.length} members, ${seconds} s`);
    // How the system performed, kept for analytics: one record per broadcast that sent something.
    if (deliveries + errors > 0) this.repo.logEvent(null, 'system.broadcast', { kind: 'picks', members: order.length, sent: deliveries, failed: errors, seconds });
    return { deliveries, errors };
  }

  /** Runs `fn` when no other pick send to this member is in progress. */
  private async locked<T>(subscriberId: number, fn: () => Promise<T>): Promise<T> {
    const run = (this.memberLocks.get(subscriberId) ?? Promise.resolve()).then(fn, fn);
    const tail = run.catch(() => undefined);
    this.memberLocks.set(subscriberId, tail);
    try {
      return await run;
    } finally {
      if (this.memberLocks.get(subscriberId) === tail) this.memberLocks.delete(subscriberId);
    }
  }

  /**
   * Checked again right before each send: the list was made when the broadcast started, and since
   * then the member may have left, got this pick another way, or filled their open picks.
   * Returns the member as they are now, or null when the pick is no longer owed.
   */
  private stillOwed(pub: Publication, subscriberId: number): Subscriber | null {
    const fresh = this.repo.getSubscriberById(subscriberId);
    if (!fresh || fresh.status !== 'active' || fresh.banned || !fresh.language) return null;
    if (this.repo.hasDelivery(pub.id, subscriberId, 'pick')) return null;
    const f = this.settings.freeLimits;
    const premium = !!this.repo.activeSubscription(subscriberId);
    // An offer may have gone out since the list was made (a win in this same run): the pick waits.
    if (!premium && this.repo.inSaleQuiet(fresh)) return null;
    if (f && !premium) {
      const open = this.repo.openPicksOf(subscriberId);
      if (open.paid > 0 || open.free >= f.maxOpen) return null;
      if (f.perDay && this.repo.freePicksToday(subscriberId) >= f.perDay) return null;
    }
    return fresh;
  }

  /** Catch-up after a crash or restart: picks and result replies that were never sent. */
  async reconcile(): Promise<{ picks: number; results: number }> {
    const picks = (await this.sendOwedPicks()).deliveries;
    const results = (await this.sendOwedResults()).replies;
    await this.syncChannel().catch((e) => console.error('channel sync failed', e instanceof Error ? e.message : e));
    return { picks, results };
  }

  /**
   * Public channel: posts the free picks it has not shown yet and the results of the ones it
   * has. Safe to call any time; each pick and each result is posted once.
   */
  async syncChannel(): Promise<{ picks: number; results: number }> {
    let picks = 0;
    let results = 0;
    if (!this.channel) return { picks, results };
    // Order: losses, then the other results, then new picks, so a loss is never the last post.
    const canPost = !this.repo.flag('publishing_paused') && Date.now() >= this.channelRetryAt;
    const newPicks = canPost
      ? this.repo.channelOwedPicks().filter((pub) => {
          const pick = JSON.parse(pub.snapshot) as Pick;
          return Date.parse(pick.expiresAt ?? pick.kickoffAt) > Date.now();
        })
      : [];
    const owed = this.repo.channelOwedResults();
    const good = owed.filter((r) => r.publication.status !== 'lost');
    const follows = good.length > 0 || newPicks.length > 0;
    const losses = owed.filter((r) => r.publication.status === 'lost' && (follows || this.holdExpired(r.publication)));
    for (const { publication: pub, messageId } of [...losses, ...good]) {
      try {
        const id = await this.channel.postResult(messageId, this.resolvedPick(pub), pub.status as Resolution['status'], this.stats());
        this.repo.setChannelResult(pub.id, id);
        this.repo.logEvent(null, 'channel.result', { publicationId: pub.id, status: pub.status });
        results++;
      } catch (e) {
        this.repo.setChannelResult(pub.id, null); // counted as an attempt; retried up to 3 times
        console.error(`channel result for #${pub.id} failed`, e instanceof Error ? e.message : e);
      }
    }
    for (const pub of newPicks) {
      const pick = JSON.parse(pub.snapshot) as Pick;
      try {
        this.repo.setChannelPost(pub.id, await this.channel.postPick(pick));
      } catch (e) {
        // Usually the bot is not an admin of the channel, or the id is wrong: wait before trying again.
        this.channelRetryAt = Date.now() + 10 * 60_000;
        console.error(`channel post failed (next try in 10 min): ${e instanceof Error ? e.message : e}`);
        break;
      }
      this.repo.logEvent(null, 'channel.pick', { publicationId: pub.id, pickId: pick.id });
      picks++;
    }
    return { picks, results };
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
      await this.deliver(sub, publicationId, 'pick', () => this.sender.sendPick(sub, pick), pickMeta(pick, 'free'));
      return pick;
    }
    return null;
  }

  /**
   * A newcomer's first pick, right after joining: the best pick that can still be bet on
   * (any batch), so nobody waits hours for the next batch. Picks already published are
   * reused (same post for everybody); returns null when nothing is open.
   */
  async sendFirstPick(sub: Subscriber): Promise<Pick | null> {
    if (this.repo.flag('publishing_paused')) return null;
    if (!this.mayGetFreePick(sub)) return null; // back after /stop with picks still open
    // Publish anything new first, so the newcomer's pick is the same publication everybody
    // else gets (a pick first sent here alone would never be broadcast to the others).
    const had = new Set(this.repo.userPublications(sub.id).map((p) => p.pick_id));
    await this.publishLatest().catch(() => undefined);
    await this.publishMissed().catch(() => undefined);
    const open = this.engine.getOpenPicks ? await this.engine.getOpenPicks() : ((await this.engine.getLatestBatch())?.picks ?? []);
    const ranked = selectPicks(open, { minOdds: this.settings.minOdds, count: open.length, minLeadMinutes: this.settings.minLeadMinutes });
    // Random share: the newcomer's first pick is drawn in their own order, not the top one for everybody.
    if (this.settings.randomPerMember) ranked.sort((a, b) => memberOrder(sub.id, a.id) - memberOrder(sub.id, b.id));
    // A pick that reached them just now through that broadcast is their first pick.
    const justGot = ranked.find((p) => {
      const pub = this.repo.getPublicationByPick(p.id);
      return !had.has(p.id) && !!pub && !!this.repo.pickMessageId(pub.id, sub.id);
    });
    if (justGot) return justGot;
    for (const pick of ranked) {
      const pub = this.repo.getPublicationByPick(pick.id);
      if (pub && (pub.status !== 'open' || this.repo.pickMessageId(pub.id, sub.id))) continue;
      const publicationId = pub?.id ?? this.repo.insertPublication(pick, pick.batchId ?? 'welcome', 'free', 'direct');
      const ok = await this.deliver(sub, publicationId, 'pick', () => this.sender.sendPick(sub, pick), { ...pickMeta(pick, 'free'), welcome: true });
      if (ok) return pick;
    }
    return null;
  }

  /** Every open pick of the engine, any batch. */
  async openPicks(): Promise<Pick[]> {
    return this.engine.getOpenPicks ? await this.engine.getOpenPicks() : ((await this.engine.getLatestBatch())?.picks ?? []);
  }

  /** The picks that can be sent right now: they pass the rules (minimum odds, kickoff far enough away). */
  eligible(picks: Pick[], now = Date.now()): Pick[] {
    return selectPicks(picks, { minOdds: this.settings.minOdds, count: picks.length, minLeadMinutes: this.settings.minLeadMinutes }, now);
  }

  /**
   * Up to `n` of the given picks for one member, in the member's own random order or, with
   * `inOrder`, in the order given; skipping any they already have, never past the open-pick limit. Published picks are reused, so results
   * reach them like everybody else. Stops if the member turns out to have blocked the bot.
   */
  sendWelcomePicks(sub: Subscriber, n: number, picks: Pick[], meta: Record<string, unknown> = {}, inOrder = false): Promise<Pick[]> {
    return this.locked(sub.id, () => this.sendWelcomePicksNow(sub, n, picks, meta, inOrder));
  }

  private async sendWelcomePicksNow(sub: Subscriber, n: number, picks: Pick[], meta: Record<string, unknown>, inOrder: boolean): Promise<Pick[]> {
    // The free-pick limits hold here too: never more than `maxOpen` open picks (3), none while a paid one is pending.
    const f = this.settings.freeLimits;
    if (f && !this.repo.activeSubscription(sub.id)) {
      const open = this.repo.openPicksOf(sub.id);
      n = open.paid > 0 ? 0 : Math.min(n, Math.max(0, f.maxOpen - open.free));
      if (f.perDay) n = Math.min(n, Math.max(0, f.perDay - this.repo.freePicksToday(sub.id)));
    }
    // `inOrder`: the caller chose the order (the same for a whole group); otherwise the member's own shuffle.
    const ordered = inOrder ? picks : [...picks].sort((a, b) => memberOrder(sub.id, a.id) - memberOrder(sub.id, b.id));
    const sent: Pick[] = [];
    for (const pick of ordered) {
      if (sent.length >= n) break;
      const pub = this.repo.getPublicationByPick(pick.id);
      if (pub && (pub.status !== 'open' || this.repo.pickMessageId(pub.id, sub.id))) continue;
      const publicationId = pub?.id ?? this.repo.insertPublication(pick, pick.batchId ?? 'welcome', 'free', 'direct');
      if (await this.deliver(sub, publicationId, 'pick', () => this.sender.sendPick(sub, pick), { ...pickMeta(pick, 'free'), ...meta })) sent.push(pick);
      else if (this.repo.getSubscriberById(sub.id)?.status === 'blocked') break;
    }
    return sent;
  }

  /** The free-pick limits for one member (see PublisherSettings.freeLimits). Premium members have none. */
  mayGetFreePick(sub: Subscriber): boolean {
    const f = this.settings.freeLimits;
    if (this.repo.activeSubscription(sub.id)) return true;
    if (this.repo.inSaleQuiet(this.repo.getSubscriberById(sub.id) ?? sub)) return false; // the chat is left to the sale
    if (!f) return true;
    const open = this.repo.openPicksOf(sub.id);
    if (open.paid > 0 || this.repo.pendingJobs(sub.id, 'deliver') > 0) return false;
    if (f.waitForResults && open.free > 0) return false;
    if (f.perDay && this.repo.freePicksToday(sub.id) >= f.perDay) return false;
    return open.free < f.maxOpen;
  }

  /** True when a newcomer joining now would get a pick (something open passes the rules). */
  async hasOpenPick(): Promise<boolean> {
    if (this.repo.flag('publishing_paused')) return false;
    try {
      const open = this.engine.getOpenPicks ? await this.engine.getOpenPicks() : ((await this.engine.getLatestBatch())?.picks ?? []);
      return selectPicks(open, { minOdds: this.settings.minOdds, count: 1, minLeadMinutes: this.settings.minLeadMinutes }).length > 0;
    } catch {
      return false;
    }
  }

  /** When the engine expects its next batch (ISO), if it says so. */
  async nextBatchAt(): Promise<string | undefined> {
    return (await this.engine.getLatestBatch().catch(() => null))?.nextGenerationAt;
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
    return this.resolvePublication(pub, status);
  }

  private async resolvePublication(
    pub: Publication,
    status: Resolution['status'],
    score?: string,
  ): Promise<{ replies: number; summarySent: boolean }> {
    // The result is stored first; the replies are then sent from the database, so a crash
    // in the middle is finished later by reconcile().
    // Only text is stored: a result must never fail to save because of the score's shape.
    this.repo.resolvePublication(pub.id, status, typeof score === 'string' ? score : null);
    return this.sendOwedResults(pub.id);
  }

  /** The pick as it ended: snapshot + score, and each leg's result for combos. */
  private resolvedPick(pub: Publication): Pick {
    const snap = JSON.parse(pub.snapshot) as Pick;
    if (!snap.legs?.length) return { ...snap, score: pub.score ?? undefined };
    const legs = this.repo.legStatuses(pub.id);
    return { ...snap, legs: snap.legs.map((l) => ({ ...l, status: (legs.get(l.id) ?? 'open') as Pick['status'] })) };
  }

  /** A held loss has waited long enough (or losses are not held at all). */
  private holdExpired(pub: Publication): boolean {
    const hours = this.settings.lossHoldHours ?? 0;
    if (hours <= 0 || !pub.resolved_at) return true;
    return Date.now() - Date.parse(pub.resolved_at.replace(' ', 'T') + 'Z') >= hours * 3_600_000;
  }

  /**
   * Sends owed result replies (one publication, or every recent one), then each user's summary
   * and sale step. For each user losses go first, and a loss with nothing to follow it waits
   * (see lossHoldHours) for a win, a draw or the next pick.
   */
  sendOwedResults(publicationId?: number): Promise<{ replies: number; summarySent: boolean }> {
    // One run at a time, like the picks: a second run would find the same replies still unsent.
    const run = this.resultsQueue.then(() => this.sendOwedResultsNow(publicationId));
    this.resultsQueue = run.catch(() => undefined);
    return run;
  }

  private async sendOwedResultsNow(publicationId?: number): Promise<{ replies: number; summarySent: boolean }> {
    let replies = 0;
    let summarySent = false;
    if (!this.readyToSend()) return { replies, summarySent }; // the bot cannot save: nothing goes out
    const rows = new Map<string, OwedResult>();
    for (const r of [...this.repo.owedResults(publicationId), ...this.repo.owedLosses()]) {
      rows.set(`${r.publication.id}:${r.subscriberId}`, r);
    }
    const bySub = new Map<number, OwedResult[]>();
    for (const r of rows.values()) {
      const list = bySub.get(r.subscriberId);
      if (list) list.push(r);
      else bySub.set(r.subscriberId, [r]);
    }
    if (bySub.size === 0) return { replies, summarySent };
    // The overall record is the same for every member of this run: worked out once, not per reply.
    const overall = this.stats();
    const started = Date.now();
    // Each member's replies go in order (losses first); many members at the same time.
    await pool([...bySub.values()], this.settings.concurrency ?? 25, async (list) => {
      const good = list.filter((r) => r.publication.status !== 'lost');
      const losses = list.filter((r) => r.publication.status === 'lost' && (good.length > 0 || this.holdExpired(r.publication)));
      for (const row of [...losses, ...good]) {
        const r = await this.sendResultRow(row, overall);
        if (!r) continue; // retried by reconcile(), up to 3 attempts
        replies++;
        if (r.summarySent) summarySent = true;
      }
    }, () => this.storageDownAt !== null);
    const seconds = Math.round((Date.now() - started) / 1000);
    // Only when something went out: with losses on hold this runs every minute and sends nothing.
    if (bySub.size >= 500 && replies > 0) console.log(`results broadcast: ${replies} sent, ${bySub.size} members, ${seconds} s`);
    if (replies > 0) this.repo.logEvent(null, 'system.broadcast', { kind: 'results', members: bySub.size, sent: replies, failed: 0, seconds });
    return { replies, summarySent };
  }

  /** Before a new pick goes to a user: the losses that were waiting for something to follow them. */
  private async flushHeldLosses(sub: Subscriber): Promise<void> {
    for (const row of this.repo.owedLosses(sub.id)) await this.sendResultRow(row);
  }

  private async sendResultRow({ publication: pub, subscriberId, messageId }: OwedResult, overall?: Stats): Promise<{ summarySent: boolean } | null> {
    // Never twice: not while another path is sending this same reply, nor once it has arrived.
    const key = `${pub.id}:${subscriberId}`;
    if (this.sendingResults.has(key) || this.repo.hasDelivery(pub.id, subscriberId, 'result')) return null;
    // The member as they are now (the list holds ids only): gone or blocked since the list was made, no reply.
    const sub = this.repo.getSubscriberById(subscriberId);
    if (!sub || sub.status !== 'active') return null;
    this.sendingResults.add(key);
    try {
      return await this.sendResultRowNow(pub, sub, messageId, overall);
    } finally {
      this.sendingResults.delete(key);
    }
  }

  private async sendResultRowNow(pub: Publication, sub: Subscriber, messageId: number, overall?: Stats): Promise<{ summarySent: boolean } | null> {
    const status = pub.status as Resolution['status'];
    const pick = this.resolvedPick(pub);
    const product = pub.product === 'free' ? undefined : this.productOf(pub.product);
    // Every user sees their own record: everything they received, free and paid.
    const stats = this.userStats(sub.id);
    const ok = await this.deliver(sub, pub.id, 'result', () => this.sender.sendResult(sub, messageId, pick, status, stats, product), {
      ...pickMeta(pick, pub.product),
      status,
      units: resultUnits(pick, status, product),
      record: `${stats.wins}/${stats.total}`,
      run: stats.run,
    });
    if (!ok) return null;
    const summarySent = await this.maybeSendUserSummary(sub);
    await this.listener?.onResolved({ publication: pub, status, subscriberIds: [sub.id], stats: overall ?? this.stats() });
    return { summarySent };
  }

  /** Poll the engine for results of open publications (fallback for missed webhooks). */
  async pollResults(): Promise<number> {
    const found: Resolution[] = [];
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
          found.push({ pickId: pick.id, status: pick.status, score: pick.score });
        }
      } catch (e) {
        const status = (e as { status?: number }).status;
        console.error(`poll ${pub.pick_id} failed`, e instanceof Error ? e.message : e);
        if (status === 429 || status === 503) break; // rate limited: try again next round
      }
    }
    // Losses are always announced before winners.
    const order = { lost: 0, void: 1, won: 2 };
    found.sort((a, b) => order[a.status] - order[b.status]);
    for (const res of found) {
      try {
        await this.resolve(res);
      } catch (e) {
        console.error(`resolve ${res.pickId} failed`, e instanceof Error ? e.message : e);
      }
    }
    return found.length;
  }

  /** Record of all free picks published (for a public channel later). Users see userStats(). */
  stats(): Stats {
    const results = this.repo.resolved(500);
    const all = computeStats(results);
    return { ...computeStats(streakWindow(results)), run: all.run, best: all.best };
  }

  /** A user's own streak (see streakWindow), over everything they received. */
  userStats(subscriberId: number): Stats {
    const results = this.repo.userResolved(subscriberId, 500);
    const all = computeStats(results);
    return { ...computeStats(streakWindow(results)), run: all.run, best: all.best };
  }

  /** Everything the user received, with no streak rule: the full record for /stats. */
  userRecord(subscriberId: number): Stats {
    return computeStats(this.repo.userResolved(subscriberId, 500));
  }

  /** Post a user's own summary when their win run reaches the threshold, once per window. */
  async maybeSendUserSummary(sub: Subscriber, force = false): Promise<boolean> {
    const resolved = streakWindow(this.repo.userResolved(sub.id, 500)); // the list is the streak: 20 rows at most
    if (resolved.length === 0) return false;
    const stats = this.userStats(sub.id);
    const dest = `user:${sub.id}`;
    if (!force && stats.run < this.settings.summaryMinRun) return false;
    if (!force && this.repo.summarySent(resolved[0]!.id, dest)) return false;
    const window = resolved
      .slice()
      .reverse()
      .map((p) => ({ publicationId: p.id, pick: JSON.parse(p.snapshot) as Pick, status: p.status, stake10: p.product !== 'free' && this.productOf(p.product)?.kind === 'single' }));
    await this.deliver(sub, null, 'summary', () => this.sender.sendSummary(sub, window, stats), { record: `${stats.wins}/${stats.total}`, run: stats.run });
    this.repo.insertSummary(resolved[0]!.id, stats.wins, stats.total, dest);
    return true;
  }

  // --- Never send what cannot be recorded --------------------------------------------------

  /** When a save failed: since then nothing is sent (see storageOk). Null while saving works. */
  private storageDownAt: number | null = null;
  private lastStorageProbe = 0;
  /** Called when saving stops working ('down', with the error) and when it works again ('up', with how long it was). */
  onStorage?: (state: 'down' | 'up', detail: string) => void;

  /** Since when sending is stopped because the bot cannot save (a time in ms), or null. */
  get savingStoppedAt(): number | null {
    return this.storageDownAt;
  }

  /**
   * Whether the bot may send. A message that cannot be recorded must not go out: the bot would
   * not know it was sent and would send it again on every run (2026-12-10: the disk filled and
   * one pick went to 13,000 members every ten minutes, all night). After a failed save nothing
   * is sent until a test save works; the test is repeated every 30 seconds.
   */
  storageOk(now = Date.now()): boolean {
    if (this.storageDownAt === null) return true;
    if (now - this.lastStorageProbe < 30_000) return false;
    this.lastStorageProbe = now;
    if (this.repo.saveError() !== null) return false;
    const minutes = Math.max(1, Math.round((now - this.storageDownAt) / 60_000));
    this.storageDownAt = null;
    this.onStorage?.('up', `${minutes} min`);
    return true;
  }

  /** A save failed: sending stops here and the owners are told (once). */
  private storageFailed(err: unknown, now = Date.now()): void {
    if (this.storageDownAt !== null) return;
    this.storageDownAt = now;
    this.lastStorageProbe = now;
    this.onStorage?.('down', err instanceof Error ? err.message : String(err));
  }

  /** Before sending to many: a real test save, so a full disk is found before the first message, not after. */
  readyToSend(): boolean {
    if (!this.storageOk()) return false;
    const error = this.repo.saveError();
    if (error === null) return true;
    this.storageFailed(new Error(error));
    return false;
  }

  /**
   * Sends one message, records it (delivery + event log). `meta` adds details to the event.
   * Nothing is sent while the bot cannot save (see storageOk): false, as for a failed send.
   */
  async deliver(
    sub: Subscriber,
    publicationId: number | null,
    kind: 'pick' | 'result' | 'summary' | 'offer' | 'text',
    send: () => Promise<number>,
    meta: Record<string, unknown> = {},
  ): Promise<boolean> {
    if (!this.storageOk()) return false;
    if (kind === 'pick') await this.flushHeldLosses(sub).catch((e) => console.error('held losses failed', e instanceof Error ? e.message : e));
    let messageId: number;
    try {
      messageId = await send();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      try {
        this.repo.insertDelivery({ publication_id: publicationId, subscriber_id: sub.id, kind, message_id: null, error: message });
        this.repo.logEvent(sub.id, 'send.failed', { kind, publicationId, error: message.slice(0, 200) });
        // 403 = the user blocked the bot: stop sending to them.
        if (message.includes('403')) this.repo.setBlocked(sub.id);
      } catch (e) {
        this.storageFailed(e);
      }
      return false;
    }
    try {
      // Each push is recorded with the member's funnel stage at that moment: together with the stage
      // changes (funnel.moved) it is what the sales agent learns from (which action moved whom).
      this.repo.insertDelivery({ publication_id: publicationId, subscriber_id: sub.id, kind, message_id: messageId, stage: sub.stage ?? null });
      // Free picks and their results go to every member, hundreds of thousands a day: the delivery
      // row above is their whole record (the pick's details are in its publication). An event as well
      // for each one filled the disk in five days (2026-12-10). Everything else is also kept as an event.
      const bulk = (kind === 'pick' || kind === 'result') && meta.product === 'free';
      if (kind === 'pick' && meta.product === 'free') this.repo.countFreePick(sub.id); // what the daily limit reads
      if (!bulk && (kind !== 'text' || meta.what)) this.repo.logEvent(sub.id, `sent.${kind}`, { publicationId, messageId, ...meta, stage: sub.stage ?? null });
    } catch (e) {
      // It went out and could not be recorded: the one thing that must not repeat. Everything stops here.
      this.storageFailed(e);
    }
    return true;
  }
}
