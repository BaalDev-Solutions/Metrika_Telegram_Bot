import type { Offer, Recurring, Repo, Subscriber } from '../db/repo.js';
import type { Plan } from '../core/plans.js';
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

/**
 * Something happened to a recurring subscription at the provider. Webhooks, polling and the
 * simulator all produce these; the SubscriptionManager applies them (idempotently).
 */
export interface SubscriptionEvent {
  type: 'activated' | 'payment_succeeded' | 'payment_failed' | 'suspended' | 'canceled' | 'dispute_opened' | 'refunded';
  /** Provider subscription session id (= recurring.session_id). */
  sessionId: string;
  /** Provider payment id, when the event is about one payment. */
  paymentId?: string;
  amount?: number;
  currency?: string;
  /** End of the paid period (ms), when the provider gives it. */
  periodEnd?: number;
  /** Who caused it, for the log. */
  source: 'webhook' | 'poll' | 'simulator';
}

export type OnSubscriptionEvent = (event: SubscriptionEvent) => Promise<void>;

export interface PaymentProvider {
  readonly name: string;
  /** True when the button only simulates a payment. */
  readonly simulated: boolean;
  /** `price` = the price this user was offered (it can differ per user in a price test). */
  checkoutButton(offer: Offer, sub: Subscriber, label: string, price: number): Promise<CheckoutButton>;
  /** Ask the provider whether this user's checkout for the offer is paid ("I've paid" button). */
  checkNow?(offerId: number, subscriberId: number): Promise<'paid' | 'pending' | 'none'>;
  /**
   * Recurring plans: a subscription checkout for this member and plan. Creates (or reuses) the
   * pending agreement row; the provider then reports activation and renewals as events.
   */
  subscribeButton(offer: Offer, sub: Subscriber, plan: Plan, label: string): Promise<CheckoutButton>;
  /** Stops future charges of an agreement (the member keeps the period already paid). */
  cancelRecurring(r: Recurring): Promise<void>;
  /** Where subscription events go (set by the app). */
  setOnSubscriptionEvent(fn: OnSubscriptionEvent): void;
}

/** Kunfupay webhook types → our subscription events. */
const SUBSCRIPTION_EVENTS: Record<string, SubscriptionEvent['type']> = {
  'subscription.activated': 'activated',
  'subscription.payment_succeeded': 'payment_succeeded',
  'subscription.payment_failed': 'payment_failed',
  'subscription.suspended': 'suspended',
  'subscription.canceled': 'canceled',
  'dispute.subscription.opened': 'dispute_opened',
  'refund.subscription.completed': 'refunded',
};

/** Testing: tapping the button counts as a successful payment. No money moves. */
export class SimulatedPayments implements PaymentProvider {
  readonly name = 'simulated';
  readonly simulated = true;
  private onEvent: OnSubscriptionEvent = async () => {};

  constructor(private readonly repo?: Repo) {}

  async checkoutButton(offer: Offer, _sub: Subscriber, label: string, _price: number): Promise<CheckoutButton> {
    return { text: `💳 ${label}`, data: `buy:${offer.id}` };
  }

  /** Tapping the button counts as subscribing: the bot then emits `activated` (see SubscriptionManager.simulatePay). */
  async subscribeButton(offer: Offer, sub: Subscriber, plan: Plan, label: string): Promise<CheckoutButton> {
    if (!this.repo) throw new Error('SimulatedPayments needs the repo for subscriptions');
    const r = this.repo.pendingRecurring(sub.id, plan.id) ??
      this.repo.createRecurring({ subscriberId: sub.id, planId: plan.id, offerId: offer.id, provider: this.name, sessionId: `sim-sub-${sub.id}-${plan.id}-${Date.now()}` });
    return { text: `🔁 ${label}`, data: `subpay:${r.id}` };
  }

  async cancelRecurring(_r: Recurring): Promise<void> {
    // Nothing to stop: no real charges. The manager records the cancellation.
  }

  setOnSubscriptionEvent(fn: OnSubscriptionEvent): void {
    this.onEvent = fn;
  }

  /** Simulator: send an event as if the provider had sent it. */
  async emit(event: SubscriptionEvent): Promise<void> {
    await this.onEvent(event);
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

  private onEvent: OnSubscriptionEvent = async () => {};

  constructor(
    private readonly client: KunfupayClient,
    private readonly repo: Repo,
    private readonly opts: {
      productDescription: (offer: Offer) => string;
      /** Where Kunfupay sends the buyer after paying: back to the bot's chat, asked at each checkout. */
      successUrl?: () => string | undefined;
      /** The store one-time payments are sold from (several EUR stores need it named). */
      storeId?: string;
      /** Recurring Premium: the Kunfupay subscription product and the payment plan id of each of our plans. */
      subscription?: { productId: string; planIds: Partial<Record<Plan['id'], string>> };
    },
  ) {}

  setOnPaid(fn: OnPaid): void {
    this.onPaid = fn;
  }

  setOnSubscriptionEvent(fn: OnSubscriptionEvent): void {
    this.onEvent = fn;
  }

  async subscribeButton(offer: Offer, sub: Subscriber, plan: Plan, label: string): Promise<CheckoutButton> {
    const pending = this.repo.pendingRecurring(sub.id, plan.id);
    if (pending?.checkout_url) return { text: `🔁 ${label}`, url: pending.checkout_url };
    const productId = this.opts.subscription?.productId;
    const paymentPlanId = this.opts.subscription?.planIds[plan.id];
    if (!productId || !paymentPlanId) throw new Error(`Kunfupay subscription plan for ${plan.id} is not configured (KUNFUPAY_SUB_* in .env)`);
    const ref = `metrika-sub${sub.id}-${plan.id}-offer${offer.id}`;
    const session = await this.client.createSubscriptionSession({
      productId,
      paymentPlanId,
      customerId: String(sub.id),
      externalReference: ref,
      metadata: { subscriberId: String(sub.id), planId: plan.id, offerId: String(offer.id) },
      successUrl: this.opts.successUrl?.(),
      idempotencyKey: ref,
    });
    if (!session.checkoutUrl) throw new Error(`Kunfupay subscription session ${session.id} returned no checkoutUrl`);
    this.repo.createRecurring({ subscriberId: sub.id, planId: plan.id, offerId: offer.id, provider: this.name, sessionId: session.id, checkoutUrl: session.checkoutUrl });
    return { text: `🔁 ${label}`, url: session.checkoutUrl };
  }

  async cancelRecurring(r: Recurring): Promise<void> {
    await this.client.cancelSubscription(r.session_id);
  }

  /**
   * Fallback for missed webhooks (and the only source while the bot has no public URL):
   * checks unpaid checkouts and agreements near or past their period end, and turns what
   * changed into the same events a webhook would send.
   */
  async pollRecurring(now = new Date()): Promise<number> {
    let events = 0;
    for (const r of this.repo.recurringToCheck(now).filter((x) => x.provider === this.name)) {
      try {
        const s = await this.client.getSubscription(r.session_id);
        const status = s.status;
        if ((status === 'active' || status === 'payment_failed') && (r.status !== 'canceled' || r.current_period_end === null)) {
          // Every succeeded payment we have not recorded yet is a payment_succeeded event.
          const known = new Set(this.repo.recurringPayments(r).map((p) => p.payment_ref));
          for (const p of await this.client.getSubscriptionPayments(r.session_id)) {
            if (p.status !== 'succeeded' || known.has(p.id)) continue;
            await this.onEvent({ type: 'payment_succeeded', sessionId: r.session_id, paymentId: p.id, amount: p.amount, currency: p.currency, periodEnd: s.currentPeriodEnd, source: 'poll' });
            events++;
          }
          if (status === 'payment_failed' && r.status === 'active') {
            await this.onEvent({ type: 'payment_failed', sessionId: r.session_id, source: 'poll' });
            events++;
          }
        } else if ((status === 'suspended' || status === 'canceled') && r.status !== status) {
          await this.onEvent({ type: status, sessionId: r.session_id, source: 'poll' });
          events++;
        }
      } catch (e) {
        console.error('Kunfupay subscription poll failed', e instanceof Error ? e.message : e);
        break; // most likely a rate limit: next round
      }
    }
    return events;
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
      successUrl: this.opts.successUrl?.(),
      storeId: this.opts.storeId,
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
  /** Where the last round stopped, so the next one goes on from there. */
  private pollCursor = 0;
  private polling = false;

  /**
   * Checks pending checkouts, at most `max` a round (Kunfupay allows 60 requests a minute per
   * endpoint, and this runs every 30 s). Each round goes on where the last one stopped: starting
   * from the first every time, the oldest used up the limit and the newest were never checked.
   */
  async pollPending(max = 20): Promise<number> {
    if (this.polling) return 0; // one round at a time: two at once double the requests
    this.polling = true;
    let paid = 0;
    try {
      const all = this.repo.pendingCheckouts();
      const from = all.findIndex((c) => c.id > this.pollCursor);
      const turn = from <= 0 ? all : [...all.slice(from), ...all.slice(0, from)];
      for (const c of turn.slice(0, max)) {
        try {
          if (await this.refresh(c.session_id)) paid++;
          this.pollCursor = c.id;
        } catch (e) {
          console.error('Kunfupay poll failed', e instanceof Error ? e.message : e);
          break; // most likely a rate limit: this one is first in the next round
        }
      }
    } finally {
      this.polling = false;
    }
    return paid;
  }

  /** Handles a verified, parsed webhook event. Returns false for duplicates. */
  async handleWebhook(event: KunfupayWebhookEvent, rawBody: string): Promise<boolean> {
    if (!this.repo.recordWebhookEvent(event.eventId, this.name, event.eventType, rawBody)) return false;
    const sessionId = event.payload.checkoutSessionId;
    if (event.eventType === 'payment.completed' && sessionId) await this.markPaid(sessionId);
    // payment.failed is not terminal (the buyer can retry), so it changes nothing.

    // Recurring subscriptions.
    const p = event.payload;
    const subSession = p.subscriptionSessionId;
    const type = SUBSCRIPTION_EVENTS[event.eventType];
    if (type && subSession) {
      if (type === 'refunded' && p.refund?.status !== 'completed') return true; // only a completed refund changes access
      await this.onEvent({ type, sessionId: subSession, paymentId: p.paymentId, amount: p.amount, currency: p.currency, periodEnd: p.currentPeriodEnd, source: 'webhook' });
    }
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
