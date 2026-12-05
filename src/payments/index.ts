import type { Offer, Repo, Subscriber } from '../db/repo.js';
import { KunfupayClient, type KunfupayWebhookEvent } from './kunfupay.js';

/**
 * Payment module (blueprint: Kunfupay module). The bot asks for a checkout button;
 * when the payment is confirmed the provider calls `onPaid` and Sales unlocks the product.
 */
export interface CheckoutButton {
  text: string;
  /** Real provider: a payment page. */
  url?: string;
  /** Simulation: a bot button that confirms the payment at once. */
  data?: string;
}

export type OnPaid = (subscriberId: number, offerId: number, paymentRef: string) => Promise<void>;

export interface PaymentProvider {
  readonly name: string;
  /** True when the button only simulates a payment. */
  readonly simulated: boolean;
  /** `price` = the price this user was offered (it can differ per user in a price test). */
  checkoutButton(offer: Offer, sub: Subscriber, label: string, price: number): Promise<CheckoutButton>;
  /** Ask the provider whether this user's checkout for the offer is paid ("I've paid" button). */
  checkNow?(offerId: number, subscriberId: number): Promise<'paid' | 'pending' | 'none'>;
}

/** Testing: tapping the button counts as a successful payment. No money moves. */
export class SimulatedPayments implements PaymentProvider {
  readonly name = 'simulated';
  readonly simulated = true;
  async checkoutButton(offer: Offer, _sub: Subscriber, label: string, _price: number): Promise<CheckoutButton> {
    return { text: `💳 ${label}`, data: `buy:${offer.id}` };
  }
}

/**
 * Real payments with a Kunfupay simple payment link: one checkout session per user and
 * offer (idempotent), confirmed by the payment.completed webhook or by polling the session.
 */
export class KunfupayPayments implements PaymentProvider {
  readonly name = 'kunfupay';
  readonly simulated = false;
  private onPaid: OnPaid = async () => {};

  constructor(
    private readonly client: KunfupayClient,
    private readonly repo: Repo,
    private readonly opts: { productDescription: (offer: Offer) => string; successUrl?: string },
  ) {}

  setOnPaid(fn: OnPaid): void {
    this.onPaid = fn;
  }

  async checkoutButton(offer: Offer, sub: Subscriber, label: string, price: number): Promise<CheckoutButton> {
    const existing = this.repo.getCheckout(offer.id, sub.id);
    if (existing) return { text: `💳 ${label}`, url: existing.url };

    const ref = `metrika-offer${offer.id}-sub${sub.id}`;
    const session = await this.client.createSession({
      amount: price,
      currency: offer.currency as 'EUR' | 'USD',
      description: this.opts.productDescription(offer),
      externalReference: ref,
      metadata: { offerId: String(offer.id), subscriberId: String(sub.id), productId: offer.product_id },
      successUrl: this.opts.successUrl,
      idempotencyKey: ref,
    });
    const url = session.checkoutUrl ?? session.paymentUrl;
    if (!url) throw new Error(`Kunfupay session ${session.id} returned no checkoutUrl`);
    this.repo.insertCheckout({ provider: this.name, sessionId: session.id, offerId: offer.id, subscriberId: sub.id, url });
    return { text: `💳 ${label}`, url };
  }

  async checkNow(offerId: number, subscriberId: number): Promise<'paid' | 'pending' | 'none'> {
    const checkout = this.repo.getCheckout(offerId, subscriberId);
    if (!checkout) return 'none';
    if (checkout.status === 'completed') return 'paid';
    return (await this.refresh(checkout.session_id)) ? 'paid' : 'pending';
  }

  /** Fallback for missed webhooks: check every pending checkout once. */
  async pollPending(): Promise<number> {
    let paid = 0;
    for (const c of this.repo.pendingCheckouts()) {
      try {
        if (await this.refresh(c.session_id)) paid++;
      } catch (e) {
        console.error('Kunfupay poll failed', e instanceof Error ? e.message : e);
        break; // most likely a rate limit: try again next round
      }
    }
    return paid;
  }

  /** Handles a verified, parsed webhook event. Returns false for duplicates. */
  async handleWebhook(event: KunfupayWebhookEvent, rawBody: string): Promise<boolean> {
    if (!this.repo.recordWebhookEvent(event.eventId, this.name, event.eventType, rawBody)) return false;
    const sessionId = event.payload.checkoutSessionId;
    if (event.eventType === 'payment.completed' && sessionId) await this.markPaid(sessionId);
    // payment.failed is not terminal (the buyer can retry), so it changes nothing.
    return true;
  }

  private async refresh(sessionId: string): Promise<boolean> {
    const session = await this.client.getSession(sessionId);
    if (session.status !== 'completed') return false;
    await this.markPaid(sessionId);
    return true;
  }

  private async markPaid(sessionId: string): Promise<void> {
    const checkout = this.repo.getCheckoutBySession(sessionId);
    if (!checkout || checkout.status === 'completed') return;
    this.repo.setCheckoutStatus(sessionId, 'completed');
    await this.onPaid(checkout.subscriber_id, checkout.offer_id, sessionId);
  }
}
