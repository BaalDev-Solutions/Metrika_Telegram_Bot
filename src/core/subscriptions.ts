import type { Recurring, Repo, Subscriber } from '../db/repo.js';
import type { PaymentProvider, SimulatedPayments, SubscriptionEvent } from '../payments/index.js';
import type { Sales } from './sales.js';
import { getPlan } from './plans.js';
import { formatPrice } from './products.js';
import { esc } from './text.js';
import { fmtShort, langOf, tx } from './i18n.js';

/**
 * Recurring Premium (weekly / monthly), charged by the payment provider every period.
 *
 * The provider (Kunfupay webhooks or polling, or the simulator) reports what happened as
 * SubscriptionEvents; this class applies them. Every handler is idempotent: events can repeat
 * and arrive out of order.
 *
 *   activated / payment_succeeded → record the payment (revenue) and extend access to the period end
 *   payment_failed                → past due; the member is told, the provider retries
 *   suspended                     → the provider gave up: access ends now
 *   canceled                      → no more renewals; the member keeps the period already paid
 *   dispute_opened / refunded     → access ends now, the payment stops counting, owners alerted
 *
 * Members cancel the renewal themselves from /subscription; owners can revoke Premium.
 * At the end of a period without payment there are 48 h of grace (see Sales.runPremiumEnd).
 */
export class SubscriptionManager {
  constructor(
    private readonly repo: Repo,
    private readonly sales: Sales,
    private readonly payments: PaymentProvider,
    private readonly alertOwners: (html: string) => Promise<void> = async () => {},
  ) {}

  async handle(ev: SubscriptionEvent, now = new Date()): Promise<void> {
    const r = this.repo.getRecurringBySession(ev.sessionId);
    if (!r) {
      console.warn(`subscription event ${ev.type} for unknown session ${ev.sessionId}`);
      return;
    }
    const sub = this.repo.getSubscriberById(r.subscriber_id);
    if (!sub) return;
    this.repo.logEvent(sub.id, `subscription.${ev.type}`, { recurring: r.id, plan: r.plan_id, paymentId: ev.paymentId, periodEnd: ev.periodEnd, source: ev.source });
    switch (ev.type) {
      case 'activated':
      case 'payment_succeeded':
        return this.onPaid(sub, r, ev, now);
      case 'payment_failed':
        return this.onFailed(sub, r);
      case 'suspended':
        return this.onSuspended(sub, r, now);
      case 'canceled':
        return this.onCanceled(sub, r, now);
      case 'dispute_opened':
      case 'refunded':
        return this.onReversed(sub, r, ev, now);
    }
  }

  private async onPaid(sub: Subscriber, r: Recurring, ev: SubscriptionEvent, now: Date): Promise<void> {
    const plan = getPlan(r.plan_id);
    if (!plan) return;
    if (r.cancel_reason === 'dispute' || r.cancel_reason === 'refund') return; // a reversed agreement never grants access again
    const payment = this.recordPayment(r, ev, plan.price, plan.currency);
    // A checkout link an owner had already cancelled was paid anyway (Kunfupay cannot cancel an
    // unpaid link): the member gets the period they paid for, the renewal is stopped at once,
    // and owners are told.
    if (r.status === 'canceled' && r.cancel_reason === 'owner' && !r.current_period_end && payment !== 'duplicate') {
      try {
        await this.payments.cancelRecurring(r);
      } catch (e) {
        console.error(`cancel late-paid subscription ${r.session_id} failed`, e instanceof Error ? e.message : e);
      }
      const who = sub.username ? `@${sub.username}` : (sub.first_name ?? sub.external_id);
      await this.alertOwners(`⚠️ <b>A cancelled Premium link was paid</b>\n${esc(who)} (user ${sub.id}) · ${esc(plan.label)}\nThey get the period they paid for; the renewal was stopped.`);
    }
    const first = r.status === 'pending';
    const knownEnd = r.current_period_end ? Date.parse(r.current_period_end) : 0;
    // The provider's period end when it gives one; otherwise one plan period after the last.
    const periodEnd = ev.periodEnd ?? (payment === 'new' ? Math.max(knownEnd, now.getTime()) + plan.days * 86_400_000 : 0);
    const keepCanceled = r.status === 'canceled' || r.status === 'suspended';
    if (periodEnd > knownEnd + 60_000) {
      this.repo.updateRecurring(r.id, {
        status: keepCanceled ? r.status : 'active',
        renews: keepCanceled ? 0 : 1,
        current_period_end: new Date(periodEnd).toISOString(),
        failed_payments: 0,
      });
      await this.sales.activateSubscription(sub, plan, r.provider, {
        endsAt: new Date(periodEnd),
        recurringId: r.id,
        renewal: !first && knownEnd > 0,
        now,
      });
    } else if (first) {
      this.repo.updateRecurring(r.id, { status: 'active', renews: 1 });
    }
  }

  /**
   * One purchase row per real payment (revenue). `activated` carries no payment id, so it
   * books a placeholder that the initial payment_succeeded then claims.
   */
  private recordPayment(r: Recurring, ev: SubscriptionEvent, price: number, currency: string): 'new' | 'matched' | 'duplicate' {
    const pays = this.repo.recurringPayments(r);
    const placeholderRef = `act:${r.session_id}`;
    const insert = (ref: string) =>
      this.repo.insertPurchase({ offerId: r.offer_id, subscriberId: r.subscriber_id, provider: r.provider, paymentRef: ref, amount: ev.amount ?? price, currency: ev.currency ?? currency });
    if (!ev.paymentId) {
      if (pays.length) return 'duplicate';
      insert(placeholderRef);
      return 'new';
    }
    if (this.repo.hasPaymentRef(ev.paymentId)) return 'duplicate';
    const placeholder = pays.find((p) => p.payment_ref === placeholderRef);
    if (placeholder && pays.length === 1) {
      this.repo.setPurchaseRef(placeholder.id, ev.paymentId);
      return 'matched';
    }
    insert(ev.paymentId);
    return 'new';
  }

  private async onFailed(sub: Subscriber, r: Recurring): Promise<void> {
    if (r.status !== 'active' && r.status !== 'past_due') return;
    this.repo.updateRecurring(r.id, { status: 'past_due', failed_payments: r.failed_payments + 1 });
    const plan = getPlan(r.plan_id);
    const amount = plan ? ` (<b>${formatPrice(plan.price, plan.currency)}</b>)` : '';
    await this.sales.publisher.deliver(sub, null, 'text', () =>
      this.sales.sender.sendText(
        sub,
        [
          tx(langOf(sub.language), `⚠️ <b>Your Premium renewal payment failed</b>${amount}`, `⚠️ <b>El pago de renovación de tu Premium ha fallado</b>${amount}`),
          '',
          tx(langOf(sub.language), 'Kunfupay will try again. Make sure your card can be charged.', 'Kunfupay lo volverá a intentar. Comprueba que tu tarjeta admite el cargo.'),
          tx(langOf(sub.language), 'If it keeps failing, Premium stops.', 'Si sigue fallando, Premium se detiene.'),
        ].join('\n'),
      ),
    );
  }

  private async onSuspended(sub: Subscriber, r: Recurring, now: Date): Promise<void> {
    if (r.status === 'suspended') return;
    this.repo.updateRecurring(r.id, { status: 'suspended', renews: 0, cancel_reason: 'suspended', canceled_at: now.toISOString() });
    const l = langOf(sub.language);
    await this.sales.stopPremium(
      sub,
      [
        tx(l, '⛔ <b>PREMIUM STOPPED</b>', '⛔ <b>PREMIUM DETENIDO</b>'),
        '',
        tx(l, 'Your renewal payment could not be charged.', 'No hemos podido cobrar tu renovación.'),
        tx(l, 'Subscribe again anytime with /subscription.', 'Vuelve a suscribirte cuando quieras con /subscription.'),
      ].join('\n'),
      now,
    );
  }

  private async onCanceled(sub: Subscriber, r: Recurring, now: Date): Promise<void> {
    if (r.status === 'canceled' || r.status === 'suspended') return; // we cancelled it ourselves, or it is already over
    this.repo.updateRecurring(r.id, { status: 'canceled', renews: 0, cancel_reason: 'provider', canceled_at: now.toISOString() });
    const access = this.repo.activeSubscription(sub.id, now);
    const l = langOf(sub.language);
    const text = access
      ? [tx(l, '🔕 <b>Auto-renewal is off</b>', '🔕 <b>La renovación automática está desactivada</b>'), tx(l, 'You keep Premium until ', 'Mantienes Premium hasta el ') + `<b>${fmtShort(access.ends_at)}</b>.`]
      : [tx(l, '🔕 <b>Your Premium subscription was cancelled</b>', '🔕 <b>Tu suscripción Premium se ha cancelado</b>'), tx(l, 'Subscribe again anytime with /subscription.', 'Vuelve a suscribirte cuando quieras con /subscription.')];
    await this.sales.publisher.deliver(sub, null, 'text', () => this.sales.sender.sendText(sub, text.join('\n')));
  }

  /** A dispute or a refund: the payment is reversed, so Premium ends now and owners are told. */
  private async onReversed(sub: Subscriber, r: Recurring, ev: SubscriptionEvent, now: Date): Promise<void> {
    const reason = ev.type === 'dispute_opened' ? 'dispute' : 'refund';
    this.repo.setPurchasesStatus(r, reason === 'dispute' ? 'disputed' : 'refunded', ev.paymentId);
    if (r.cancel_reason !== reason) {
      this.repo.updateRecurring(r.id, { status: 'canceled', renews: 0, cancel_reason: reason, canceled_at: now.toISOString() });
      if (this.repo.activeSubscription(sub.id, now)) {
        const l = langOf(sub.language);
        await this.sales.stopPremium(
          sub,
          [
            tx(l, '⛔ <b>PREMIUM STOPPED</b>', '⛔ <b>PREMIUM DETENIDO</b>'),
            '',
            reason === 'dispute' ? tx(l, 'The payment was disputed with your bank.', 'Tu banco ha abierto una disputa por este pago.') : tx(l, 'The payment was refunded.', 'El pago ha sido reembolsado.'),
            tx(l, 'Questions? /support', '¿Dudas? /support'),
          ].join('\n'),
          now,
        );
      }
    }
    const who = sub.username ? `@${sub.username}` : (sub.first_name ?? sub.external_id);
    await this.alertOwners(
      [`🚨 <b>${reason === 'dispute' ? 'Dispute opened' : 'Refund completed'}</b> · Premium`, `${esc(who)} (user ${sub.id}) · ${esc(r.plan_id)}`, 'Premium was stopped and the payment no longer counts as revenue.'].join('\n'),
    );
  }

  // --- Member and owner actions -----------------------------------------------------------

  /** Member: stop future renewals. Premium stays until the end of the period already paid. */
  async cancelRenewal(sub: Subscriber, by: 'user' | 'owner', now = new Date()): Promise<'ok' | 'none' | 'error'> {
    const r = this.repo.renewingRecurring(sub.id);
    if (!r) return 'none';
    try {
      await this.payments.cancelRecurring(r);
    } catch (e) {
      console.error(`cancel subscription ${r.session_id} failed`, e instanceof Error ? e.message : e);
      return 'error';
    }
    this.repo.updateRecurring(r.id, { status: 'canceled', renews: 0, cancel_reason: by, canceled_at: now.toISOString() });
    this.repo.logEvent(sub.id, 'subscription.renewal_canceled', { recurring: r.id, by });
    return 'ok';
  }

  /** Owner: end Premium now (stops the renewal too). */
  async revoke(sub: Subscriber, now = new Date()): Promise<boolean> {
    const renewing = this.repo.renewingRecurring(sub.id);
    if (renewing) await this.cancelRenewal(sub, 'owner', now);
    if (!this.repo.activeSubscription(sub.id, now)) return !!renewing;
    const l = langOf(sub.language);
    await this.sales.stopPremium(sub, [tx(l, '⛔ <b>Your Premium has been ended by support.</b>', '⛔ <b>El equipo de soporte ha cancelado tu Premium.</b>'), tx(l, 'Questions? /support', '¿Dudas? /support')].join('\n'), now);
    return true;
  }

  // --- Simulation (PAYMENTS=simulated) ----------------------------------------------------

  /** The member tapped a simulated subscribe button: the provider "activates" and charges the first period. */
  async simulateSubscribe(recurringId: number, now = new Date()): Promise<string> {
    const r = this.repo.getRecurring(recurringId);
    const l = langOf(r ? this.repo.getSubscriberById(r.subscriber_id)?.language : null);
    if (!r || !this.isSimulator()) return tx(l, 'Not available', 'No disponible');
    if (r.status !== 'pending') return tx(l, 'Already active', 'Ya está activa');
    const plan = getPlan(r.plan_id)!;
    const periodEnd = now.getTime() + plan.days * 86_400_000;
    await this.sim().emit({ type: 'activated', sessionId: r.session_id, periodEnd, source: 'simulator' });
    await this.sim().emit({ type: 'payment_succeeded', sessionId: r.session_id, paymentId: `sim-pay-${r.id}-1`, amount: plan.price, currency: plan.currency, periodEnd, source: 'simulator' });
    return tx(l, 'Subscribed ✅', 'Suscripción activada ✅');
  }

  /** Owner test: what the provider would send next for this member's subscription. */
  async simulate(sub: Subscriber, what: 'renew' | 'fail' | 'suspend' | 'cancel' | 'dispute' | 'refund', now = new Date()): Promise<string> {
    if (!this.isSimulator()) return 'Only with simulated payments';
    const r = this.repo.latestRecurring(sub.id);
    if (!r || r.status === 'pending') return 'No subscription to simulate on: subscribe first with /subscription';
    const plan = getPlan(r.plan_id)!;
    const n = this.repo.recurringPayments(r).length + 1;
    const base = Math.max(r.current_period_end ? Date.parse(r.current_period_end) : 0, now.getTime());
    const ev: SubscriptionEvent =
      what === 'renew'
        ? { type: 'payment_succeeded', sessionId: r.session_id, paymentId: `sim-pay-${r.id}-${n}`, amount: plan.price, currency: plan.currency, periodEnd: base + plan.days * 86_400_000, source: 'simulator' }
        : what === 'fail'
          ? { type: 'payment_failed', sessionId: r.session_id, source: 'simulator' }
          : what === 'suspend'
            ? { type: 'suspended', sessionId: r.session_id, source: 'simulator' }
            : what === 'cancel'
              ? { type: 'canceled', sessionId: r.session_id, source: 'simulator' }
              : { type: what === 'dispute' ? 'dispute_opened' : 'refunded', sessionId: r.session_id, source: 'simulator' };
    await this.sim().emit(ev);
    return `Simulated: ${ev.type}`;
  }

  private isSimulator(): boolean {
    return this.payments.simulated && 'emit' in this.payments;
  }

  private sim(): SimulatedPayments {
    return this.payments as SimulatedPayments;
  }
}
