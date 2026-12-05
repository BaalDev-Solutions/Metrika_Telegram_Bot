import type { Offer, Repo, Subscriber } from '../db/repo.js';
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
}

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
    const stats = this.publisher.stats();
    const lastRun = this.repo
      .resolved(Math.max(run, 1))
      .reverse()
      .map((p) => JSON.parse(p.snapshot) as Pick);

    const results = this.repo
      .resolved(10)
      .reverse()
      .map((p) => p.status as 'won' | 'lost' | 'void');
    const image = this.images?.streak({ run, results, wins: stats.wins, total: stats.total, rate: stats.rate });
    const sendStreak = (html: string) =>
      image
        ? this.publisher.deliver(sub, null, 'text', () => this.sender.sendImage(sub, image, html))
        : send(html);
    await sendStreak(
      [
        `🔥 <b>${run} wins in a row</b>`,
        '',
        ...lastRun.map((p) => `✅ ${esc(p.homeTeam)} vs ${esc(p.awayTeam)} @${p.odds.toFixed(2)}`),
        '',
        `📊 Record ${stats.wins}/${stats.total} ✅  (${stats.rate}%)`,
      ].join('\n'),
    );
    await this.sleep(this.settings.warmupDelayMs);

    await send(
      [
        '⏳ <b>Get ready.</b>',
        '',
        `The next prediction is our <b>best of the day</b>: the highest-confidence pick that passes our ${product.name} rules.`,
      ].join('\n'),
    );
    await this.sleep(this.settings.warmupDelayMs);

    const testimonials = this.repo.approvedTestimonials(3);
    if (testimonials.length > 0) {
      await send(
        [
          '💬 <b>Members who won</b>',
          '',
          ...testimonials.map((t) => {
            const pick = t.snapshot ? (JSON.parse(t.snapshot) as Pick) : null;
            const detail = pick ? ` — won @${pick.odds.toFixed(2)}` : '';
            return `“${esc(t.text)}”\n<i>${esc(t.author)}${detail}</i>`;
          }),
        ].join('\n\n'),
      );
      await this.sleep(this.settings.warmupDelayMs);
    }

    await send(`⚠️ <b>Only ${this.settings.offerCap} places.</b> The fastest get it. When they’re gone, it’s closed.`);
    await this.sleep(this.settings.warmupDelayMs);

    await this.makeOffer(sub, 'streak', run);
  }

  async onResolved(e: Parameters<ResolutionListener['onResolved']>[0]): Promise<void> {
    const { publication, status } = e;
    if (publication.product === 'free') {
      if (status === 'won' && e.stats.run >= this.settings.triggerRun) await this.offerToFreeUsers(e.stats.run);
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
        await this.makeOffer(sub, 'after_win', e.stats.run);
      } else {
        // Draw, or a lost recovery pick: back to buyer, next offer on the next trigger.
        this.repo.setState(sub.id, 'buyer');
      }
    }
  }

  /** The win run is on: offer STAKE 10 to every user still on the free plan. */
  async offerToFreeUsers(run: number): Promise<number> {
    const users = this.repo.subscribersInState('free');
    // Warm-ups run in the background so resolving a pick is not held up by the pauses.
    for (const sub of users) {
      this.repo.setState(sub.id, 'warming');
      void this.warmUpThenOffer(sub, run).catch((e) => console.error('warm-up failed', e));
    }
    return users.length;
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
        deadline: new Date(Date.now() + this.settings.offerMinutes * 60_000).toISOString(),
        reason,
      });
    const checkout = await this.payments.checkoutButton(offer, sub, `Get ${product.name} – ${formatPrice(offer.price, offer.currency)}`);
    const taken = this.repo.purchaseCount(offer.id);
    const ok = await this.publisher.deliver(sub, null, 'offer', () =>
      this.sender.sendOffer(sub, offer, product, { run, taken, checkout }),
    );
    if (ok) this.repo.setState(sub.id, 'offered');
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
      amount: offer.price,
      currency: offer.currency,
    });
    this.repo.setState(sub.id, 'buyer');
    const product = PRODUCTS[offer.product_id as Product['id']];
    if (opts.paid) {
      await this.publisher.deliver(sub, null, 'text', () =>
        this.sender.sendText(sub, `✅ <b>Payment received.</b> Here is your ${esc(product.name)}.`),
      );
    }
    await this.deliverProduct(sub, product);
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

  async decline(sub: Subscriber): Promise<void> {
    this.repo.setState(sub.id, 'slowed');
    await this.publisher.deliver(sub, null, 'text', () =>
      this.sender.sendText(sub, '👍 No problem. We keep sending you free picks.'),
    );
  }

  /** Build the product from fresh picks; buyers alternate between the top equally good picks. */
  private async deliverProduct(sub: Subscriber, product: Product): Promise<void> {
    const picks = productCandidates(
      product,
      (await this.candidates()).filter((p) => {
        const pub = this.repo.getPublicationByPick(p.id);
        return !pub || pub.product === product.id; // never reuse a free pick as a paid one
      }),
    );
    if (picks.length === 0) {
      await this.publisher.deliver(sub, null, 'text', () =>
        this.sender.sendText(sub, `⏳ No pick meets the ${product.name} rules right now. It will arrive with the next batch.`),
      );
      return;
    }
    const group = sub.id % picks.length;
    const pick = picks[group]!;
    const existing = this.repo.getPublicationByPick(pick.id);
    const publicationId = existing?.id ?? this.repo.insertPublication(pick, `paid-${product.id}`, product.id);
    await this.publisher.deliver(sub, publicationId, 'pick', () => this.sender.sendPick(sub, pick, product));
  }
}
