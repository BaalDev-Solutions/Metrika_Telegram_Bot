import type { Offer, Repo, Subscriber } from '../db/repo.js';
import type { Pick } from '../engine/types.js';
import type { PaymentProvider } from '../payments/index.js';
import type { Publisher, ResolutionListener, Sender } from './publisher.js';
import { PRODUCTS, formatPrice, productCandidates, type Product } from './products.js';

export interface SalesSettings {
  /** Free win run that triggers the first offer (more than 3 wins = 4). */
  triggerRun: number;
  /** Real cap: the offer closes after this many purchases. */
  offerCap: number;
  /** Real deadline, minutes after the offer is created. */
  offerMinutes: number;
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
    private readonly payments: PaymentProvider,
    /** Fresh engine picks to build paid products from. */
    private readonly candidates: () => Promise<Pick[]>,
    private readonly settings: SalesSettings,
  ) {}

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
    for (const sub of users) await this.makeOffer(sub, 'streak', run);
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
  async confirmPurchase(sub: Subscriber, offerId: number, paymentRef: string | null): Promise<string> {
    const offer = this.repo.getOffer(offerId);
    if (!offer) return 'Offer not found.';
    if (Date.parse(offer.deadline) <= Date.now()) return 'This offer has closed.';
    if (this.repo.purchaseCount(offer.id) >= offer.cap) return 'This offer is sold out.';
    if (this.repo.hasPurchased(offer.id, sub.id)) return 'You already bought this one.';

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
    await this.deliverProduct(sub, product);
    return 'Payment confirmed ✅';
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
