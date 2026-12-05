import type { Followup, Offer, Repo, Subscriber } from '../db/repo.js';
import { computeStats } from './stats.js';
import { PLAYBOOKS, scheduleTimes } from './playbooks.js';
import { EXPERIMENTS, getExperiment, type Experiment, type Variant } from './experiments.js';
import { chooseArm, probabilityBest } from './policy.js';
import { STAKE10_PRICING, choosePrice, type PriceDecision, type PricingPolicy } from './pricing.js';
import type { Pick } from '../engine/types.js';
import type { PaymentProvider } from '../payments/index.js';
import type { Publisher, ResolutionListener, Sender } from './publisher.js';
import { esc } from './text.js';
import type { StreakCardData } from '../images/streakCard.js';
import { PRODUCTS, formatPrice, productCandidates, type Product } from './products.js';

export interface SalesSettings {
  /** Free win run that triggers the first offer (more than 3 wins = 4). */
  triggerRun: number;
  /** Real cap: the offer closes after this many purchases. */
  offerCap: number;
  /** Real deadline, minutes after the offer is created. */
  offerMinutes: number;
  /** Pause between warm-up messages. */
  warmupDelayMs: number;
  /** One time unit: 60 000 ms in production (minutes), 1 000 ms in fast test mode (seconds). */
  timeUnitMs: number;
  /** A/B tests the agent runs (default: EXPERIMENTS). */
  experiments?: Experiment[];
  /** STAKE 10 pricing policy (default: STAKE10_PRICING). */
  pricing?: PricingPolicy;
}

const FOLLOWUP_POLICY = 'followups';

/**
 * Sales logic (blueprint: rules engine + user states).
 *   free --(win run)--> offered --buy--> buyer --win--> offered
 *                          |                 \--loss--> recovery --> buyer
 *                          \--not now--> slowed
 */
export class Sales implements ResolutionListener {
  constructor(
    private readonly repo: Repo,
    private readonly publisher: Publisher,
    private readonly sender: Sender,
    readonly payments: PaymentProvider,
    /** Fresh engine picks to build paid products from. */
    private readonly candidates: () => Promise<Pick[]>,
    private readonly settings: SalesSettings,
    /** Optional image renderers (kept out of core so tests need no image engine). */
    private readonly images?: { streak: (d: StreakCardData) => Buffer },
  ) {}

  private sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  /**
   * Warm-up before a sale (every step uses real data):
   *   1. the winning run, from the record
   *   2. "the next one is our best pick of the day" (STAKE 10 = top confidence that passes its rules)
   *   3. comments from members who won and agreed to share them (skipped if there are none)
   *   4. scarcity: the real cap of the offer
   *   5. the offer itself
   */
  async warmUpThenOffer(sub: Subscriber, run: number): Promise<void> {
    const product = PRODUCTS.stake10;
    const send = (html: string) => this.publisher.deliver(sub, null, 'text', () => this.sender.sendText(sub, html));
    // Everything below is this user's own record (the free picks they received).
    const stats = this.publisher.userStats(sub.id);
    const lastRun = this.repo
      .userResolved(sub.id, Math.max(run, 1))
      .reverse()
      .map((p) => JSON.parse(p.snapshot) as Pick);

    const results = this.repo
      .userResolved(sub.id, 10)
      .reverse()
      .map((p) => p.status as 'won' | 'lost' | 'void');
    const image = this.images?.streak({ run, results, wins: stats.wins, total: stats.total, rate: stats.rate });
    const sendStreak = (html: string) =>
      image
        ? this.publisher.deliver(sub, null, 'text', () => this.sender.sendImage(sub, image, html))
        : send(html);
    // Phone-first copy: short lines, the key facts in bold (wins, odds, record, places, price).
    await sendStreak(
      [
        `🔥 <b>${run} WINS IN A ROW</b>`,
        '',
        ...lastRun.map((p) => `✅ <b>@${p.odds.toFixed(2)}</b>  ${esc(p.homeTeam)} – ${esc(p.awayTeam)}`),
        '',
        `📊 <b>${stats.wins}/${stats.total}</b> · <b>${stats.rate}%</b> hit rate`,
      ].join('\n'),
    );
    await this.sleep(this.settings.warmupDelayMs);

    const testimonials = this.repo.approvedTestimonials(3);
    if (testimonials.length > 0) {
      await send(
        [
          '💬 <b>THEY WON</b>',
          '',
          ...testimonials.map((t) => {
            const pick = t.snapshot ? (JSON.parse(t.snapshot) as Pick) : null;
            const odds = pick ? ` · <b>✅ @${pick.odds.toFixed(2)}</b>` : '';
            return `“${esc(t.text)}”\n<i>${esc(t.author)}</i>${odds}`;
          }),
        ].join('\n\n'),
      );
      await this.sleep(this.settings.warmupDelayMs);
    }

    await send(
      [
        '⏳ <b>GET READY</b>',
        '',
        `Next: our <b>BEST PICK</b> of the day 🎯`,
        `⚠️ Only <b>${this.settings.offerCap} places</b>. First come, first served.`,
      ].join('\n'),
    );
    await this.sleep(this.settings.warmupDelayMs);

    await this.makeOffer(sub, 'streak', run);
  }

  async onResolved(e: Parameters<ResolutionListener['onResolved']>[0]): Promise<void> {
    const { publication, status } = e;
    if (publication.product === 'free') {
      // Personal: each user is offered when *their own* run of free wins is long enough.
      if (status !== 'won') return;
      for (const id of e.subscriberIds) {
        const sub = this.repo.getSubscriberById(id);
        if (!sub || sub.status !== 'active' || sub.state !== 'free') continue;
        const run = this.publisher.userStats(sub.id).run;
        if (run < this.settings.triggerRun) continue;
        this.repo.setState(sub.id, 'warming');
        // Warm-ups run in the background so resolving a pick is not held up by the pauses.
        void this.warmUpThenOffer(sub, run).catch((err) => console.error('warm-up failed', err));
      }
      return;
    }
    for (const id of e.subscriberIds) {
      const sub = this.repo.getSubscriberById(id);
      if (!sub || sub.status !== 'active') continue;
      if (publication.product === 'stake10' && status === 'lost') {
        // Lost a paid pick: one free recovery STAKE 10.
        this.repo.setState(sub.id, 'recovery');
        await this.publisher.deliver(sub, null, 'text', () =>
          this.sender.sendText(sub, '😤 We missed the last one. Here is your next <b>STAKE 10</b>, free.'),
        );
        await this.deliverProduct(sub, PRODUCTS.recovery);
      } else if (status === 'won') {
        this.repo.setState(sub.id, 'buyer');
        await this.askForTestimonial(sub, publication.id);
        await this.makeOffer(sub, 'after_win', this.publisher.userStats(sub.id).run);
      } else {
        // Draw, or a lost recovery pick: back to buyer, next offer on the next trigger.
        this.repo.setState(sub.id, 'buyer');
      }
    }
  }

  async makeOffer(sub: Subscriber, reason: Offer['reason'], run: number): Promise<void> {
    const product = PRODUCTS.stake10;
    const offer =
      this.repo.activeOffer(product.id, reason) ??
      this.repo.createOffer({
        product_id: product.id,
        price: product.price,
        currency: product.currency,
        cap: this.settings.offerCap,
        deadline: new Date(Date.now() + this.settings.offerMinutes * this.settings.timeUnitMs).toISOString(),
        reason,
      });
    // A/B tests: this user's headline and price for this offer.
    const copy = this.assignVariant(sub, offer, 'offer-copy');
    await this.reservePick(sub, offer, product);
    this.setPrice(sub, offer);
    const price = this.priceFor(sub, offer);
    const checkout = await this.payments.checkoutButton(offer, sub, `Get ${product.name} – ${formatPrice(price, offer.currency)}`, price);
    const taken = this.repo.purchaseCount(offer.id);
    const headline = copy?.headline?.replace('{run}', String(run));
    const ok = await this.publisher.deliver(sub, null, 'offer', () =>
      this.sender.sendOffer(sub, offer, product, { run, taken, checkout, price, headline }),
    );
    if (ok) {
      this.repo.setState(sub.id, 'offered');
      this.scheduleFollowups(sub, offer);
    }
  }

  /** Payment confirmed (simulated button or Kunfupay webhook). */
  /**
   * `paid: true` = money was really taken (Kunfupay confirmed it): always deliver, even if the
   * offer closed or filled up while the buyer was paying.
   */
  async confirmPurchase(sub: Subscriber, offerId: number, paymentRef: string | null, opts: { paid?: boolean } = {}): Promise<string> {
    const offer = this.repo.getOffer(offerId);
    if (!offer) return 'Offer not found.';
    if (this.repo.hasPurchased(offer.id, sub.id)) return 'You already bought this one.';
    if (!opts.paid && Date.parse(offer.deadline) <= Date.now()) return 'This offer has closed.';
    if (!opts.paid && this.repo.purchaseCount(offer.id) >= offer.cap) return 'This offer is sold out.';

    this.repo.insertPurchase({
      offerId: offer.id,
      subscriberId: sub.id,
      provider: this.payments.name,
      paymentRef,
      amount: this.priceFor(sub, offer),
      currency: offer.currency,
    });
    this.repo.setState(sub.id, 'buyer');
    this.repo.cancelFollowups(sub.id, offer.id);
    this.repo.setDecisionOutcome(sub.id, offer.id, 'bought');
    const product = PRODUCTS[offer.product_id as Product['id']];
    if (opts.paid) {
      await this.publisher.deliver(sub, null, 'text', () =>
        this.sender.sendText(sub, `✅ <b>Payment received.</b> Here is your ${esc(product.name)}.`),
      );
    }
    await this.deliverProduct(sub, product, offer.id);
    return 'Payment confirmed ✅';
  }

  /** After a paid win: invite the member to share a comment (used in future warm-ups, with consent). */
  async askForTestimonial(sub: Subscriber, publicationId: number): Promise<void> {
    await this.publisher.deliver(sub, null, 'text', () =>
      this.sender.sendText(sub, '🙌 Congratulations! Want to tell other members how it went?', [
        { text: '✍️ Share my win', data: `testi:${publicationId}` },
      ]),
    );
  }

  // --- Follow-ups: pushes after the offer --------------------------------------------

  private get experiments(): Experiment[] {
    return this.settings.experiments ?? EXPERIMENTS;
  }

  /**
   * The sales agent's A/B decision for one experiment: which variant this user sees for
   * this offer. Kept for the whole offer (showing it again reuses it).
   *   'ab'     → equal random split.
   *   'bandit' → Thompson sampling on past outcomes (by revenue when goal = 'revenue').
   */
  assignVariant(sub: Subscriber, offer: Offer, experimentId: string): Variant | undefined {
    const exp = getExperiment(experimentId, this.experiments);
    if (!exp || exp.variants.length === 0) return undefined;
    const existing = this.repo.getDecision(sub.id, offer.id, exp.id);
    if (existing) return exp.variants.find((v) => v.id === existing.arm);

    let chosen: Variant;
    if (exp.mode === 'rule') return undefined; // decided by its rule (e.g. setPrice), not here
    if (exp.mode === 'ab') {
      chosen = exp.variants[Math.floor(Math.random() * exp.variants.length)]!;
    } else {
      const byArm = new Map(this.repo.armStats(exp.id).map((r) => [r.arm, r]));
      const id = chooseArm(
        exp.variants.map((v) => ({ arm: v.id, successes: byArm.get(v.id)?.bought ?? 0, failures: byArm.get(v.id)?.failed ?? 0 })),
        Math.random,
        exp.goal === 'revenue' ? Object.fromEntries(exp.variants.map((v) => [v.id, v.price ?? 1])) : undefined,
      );
      chosen = exp.variants.find((v) => v.id === id)!;
    }
    this.repo.insertDecision(sub.id, offer.id, exp.id, chosen.id);
    return chosen;
  }

  /** Pricing policy: price from the streak and the demand of the last offer. Kept for the whole offer. */
  setPrice(sub: Subscriber, offer: Offer): PriceDecision | null {
    if (this.repo.getDecision(sub.id, offer.id, 'price')) return null;
    const exp = getExperiment('price', this.experiments);
    if (exp && exp.mode !== 'rule') {
      this.assignVariant(sub, offer, 'price'); // price handled as an A/B test instead
      return null;
    }
    const decision = choosePrice(
      {
        purchases: this.repo.purchasesBy(sub.id),
        userRun: computeStats(this.repo.userPaidResults(sub.id)).run,
        odds: this.repo.getReservedPick(sub.id, offer.id)?.odds,
      },
      this.settings.pricing ?? STAKE10_PRICING,
    );
    this.repo.insertDecision(sub.id, offer.id, 'price', `p${decision.price}`);
    return decision;
  }

  /** Chooses this user's pick for the offer now (its odds set the price) and keeps it for delivery. */
  private async reservePick(sub: Subscriber, offer: Offer, product: Product): Promise<Pick | undefined> {
    const existing = this.repo.getReservedPick(sub.id, offer.id);
    if (existing) return existing;
    const pick = await this.choosePick(sub, product);
    if (pick) this.repo.reservePick(sub.id, offer.id, pick);
    return pick;
  }

  /** Best eligible picks for the product; buyers are split across them (group by user). */
  private async choosePick(sub: Subscriber, product: Product): Promise<Pick | undefined> {
    const picks = productCandidates(
      product,
      (await this.candidates()).filter((p) => {
        const pub = this.repo.getPublicationByPick(p.id);
        return !pub || pub.product === product.id; // never reuse a free pick as a paid one
      }),
    );
    return picks.length ? picks[sub.id % picks.length] : undefined;
  }

  /** Price this user was offered (pricing policy or price test), else the offer price. */
  priceFor(sub: Subscriber, offer: Offer): number {
    const d = this.repo.getDecision(sub.id, offer.id, 'price');
    if (!d) return offer.price;
    const v = getExperiment('price', this.experiments)?.variants.find((x) => x.id === d.arm);
    return v?.price ?? Number(d.arm.replace(/^p/, ''));
  }

  /** Schedules the push playbook chosen by the followups experiment. */
  private scheduleFollowups(sub: Subscriber, offer: Offer): void {
    const fresh = !this.repo.getDecision(sub.id, offer.id, FOLLOWUP_POLICY);
    const variant = this.assignVariant(sub, offer, FOLLOWUP_POLICY);
    if (!fresh || !variant?.playbook) return; // offer shown again (e.g. after "Yes"): keep the running playbook
    const pb = PLAYBOOKS.find((p) => p.id === variant.playbook);
    if (!pb) return;
    scheduleTimes(pb, Date.now(), Date.parse(offer.deadline), this.settings.timeUnitMs).forEach((step, i) =>
      this.repo.scheduleFollowup(sub.id, offer.id, i, step.kind, new Date(step.at)),
    );
  }

  /** What the agent has learned, per experiment and variant. */
  learningReport(): Array<{
    experiment: Experiment;
    variants: Array<{ variant: Variant; shown: number; bought: number; failed: number; pending: number; conversion: number; revenuePerOffer: number; pBest: number }>;
  }> {
    return this.experiments.map((exp) => {
      const byArm = new Map(this.repo.armStats(exp.id).map((r) => [r.arm, r]));
      const stats = exp.variants.map((v) => ({ arm: v.id, successes: byArm.get(v.id)?.bought ?? 0, failures: byArm.get(v.id)?.failed ?? 0 }));
      const values = exp.goal === 'revenue' ? Object.fromEntries(exp.variants.map((v) => [v.id, v.price ?? 1])) : undefined;
      const pBest = probabilityBest(stats, values);
      return {
        experiment: exp,
        variants: exp.variants.map((v) => {
          const r = byArm.get(v.id);
          const bought = r?.bought ?? 0;
          const failed = r?.failed ?? 0;
          const decided = bought + failed;
          const conversion = decided ? bought / decided : 0;
          return {
            variant: v,
            shown: r?.shown ?? 0,
            bought,
            failed,
            pending: r?.pending ?? 0,
            conversion,
            revenuePerOffer: conversion * (v.price ?? PRODUCTS.stake10.price),
            pBest: pBest[v.id] ?? 0,
          };
        }),
      };
    });
  }

  /** Sends due follow-ups. Called by a timer; skips users who bought, said no or whose offer closed. */
  async processFollowups(now = new Date()): Promise<number> {
    this.repo.expireDecisions(now); // offers that closed without a purchase teach the agent too
    let sent = 0;
    for (const f of this.repo.dueFollowups(now)) {
      const sub = this.repo.getSubscriberById(f.subscriber_id);
      const offer = this.repo.getOffer(f.offer_id);
      const open =
        sub?.status === 'active' &&
        sub.state === 'offered' &&
        offer &&
        Date.parse(offer.deadline) > now.getTime() &&
        this.repo.purchaseCount(offer.id) < offer.cap &&
        !this.repo.hasPurchased(offer.id, sub.id);
      if (!open) {
        this.repo.setFollowupStatus(f.id, 'cancelled');
        continue;
      }
      const ok = await this.sendFollowup(sub!, offer!, f.kind, now);
      this.repo.setFollowupStatus(f.id, ok ? 'sent' : 'cancelled');
      if (ok) sent++;
    }
    return sent;
  }

  private async sendFollowup(sub: Subscriber, offer: Offer, kind: Followup['kind'], now: Date): Promise<boolean> {
    const product = PRODUCTS[offer.product_id as Product['id']];
    const text = (html: string, buttons?: Array<{ text: string; data?: string; url?: string }>) =>
      this.publisher.deliver(sub, null, 'text', () => this.sender.sendText(sub, html, buttons));

    if (kind === 'interest') {
      return text(`🤔 <b>Interested in ${esc(product.name)}?</b>`, [
        { text: '✅ Yes', data: `interest:${offer.id}:yes` },
        { text: '❌ No', data: `interest:${offer.id}:no` },
      ]);
    }
    if (kind === 'record') {
      // Real record: this product's own results once it has 3+, otherwise the free picks.
      const own = this.repo.productResults(product.id, 12);
      const ownStats = computeStats(own);
      const useOwn = ownStats.total >= 3;
      const st = useOwn ? ownStats : computeStats(this.repo.userResolved(sub.id, 12));
      if (st.total === 0) return false;
      const what = useOwn ? `${esc(product.name)} picks` : 'picks';
      return text(`🏆 We won <b>${st.wins}/${st.total}</b> of our last ${what}`);
    }
    // expiring
    const minutes = Math.max(1, Math.round((Date.parse(offer.deadline) - now.getTime()) / 60_000));
    const left = offer.cap - this.repo.purchaseCount(offer.id);
    const price = this.priceFor(sub, offer);
    const checkout = await this.payments.checkoutButton(offer, sub, `Get ${product.name} – ${formatPrice(price, offer.currency)}`, price);
    return text(
      [`⏰ <b>EXPIRING IN ${minutes} MIN</b>`, `👥 Only <b>${left}</b> places left`].join('\n'),
      [{ text: checkout.text, url: checkout.url, data: checkout.data }],
    );
  }

  /**
   * Answer to "Interested?". Yes → one short text with the buy button (never the offer
   * post again: keep the chat clean). No → stop pushing.
   */
  async answerInterest(sub: Subscriber, offerId: number, yes: boolean): Promise<void> {
    const offer = this.repo.getOffer(offerId);
    if (!offer) return;
    if (!yes) return this.decline(sub, offerId);
    const product = PRODUCTS[offer.product_id as Product['id']];
    const price = this.priceFor(sub, offer);
    const checkout = await this.payments.checkoutButton(offer, sub, `Get ${product.name} – ${formatPrice(price, offer.currency)}`, price);
    await this.publisher.deliver(sub, null, 'text', () =>
      this.sender.sendText(sub, `👍 <b>Great!</b> Get your <b>${esc(product.name)}</b> here 👇`, [
        { text: checkout.text, url: checkout.url, data: checkout.data },
      ]),
    );
  }

  async decline(sub: Subscriber, offerId?: number): Promise<void> {
    if (offerId) {
      this.repo.cancelFollowups(sub.id, offerId);
      this.repo.setDecisionOutcome(sub.id, offerId, 'no');
    }
    this.repo.setState(sub.id, 'slowed');
    await this.publisher.deliver(sub, null, 'text', () =>
      this.sender.sendText(sub, '👍 <b>Understood.</b> You can keep winning, although slower, with the free picks.'),
    );
  }

  /** Build the product from fresh picks; buyers alternate between the top equally good picks. */
  /** Delivers the product: the pick reserved for this offer if it can still be bet on, else a fresh one. */
  private async deliverProduct(sub: Subscriber, product: Product, offerId?: number): Promise<void> {
    const reserved = offerId ? this.repo.getReservedPick(sub.id, offerId) : undefined;
    const stillOpen = reserved && Date.parse(reserved.kickoffAt) > Date.now() + 10 * 60_000;
    const pick = stillOpen ? reserved : await this.choosePick(sub, product);
    if (!pick) {
      await this.publisher.deliver(sub, null, 'text', () =>
        this.sender.sendText(sub, `⏳ No pick meets the ${product.name} rules right now. It will arrive with the next batch.`),
      );
      return;
    }
    const existing = this.repo.getPublicationByPick(pick.id);
    const publicationId = existing?.id ?? this.repo.insertPublication(pick, `paid-${product.id}`, product.id);
    await this.publisher.deliver(sub, publicationId, 'pick', () => this.sender.sendPick(sub, pick, product));
  }

}
