import type { Feedback, Followup, Offer, Repo, Subscriber } from '../db/repo.js';
import { computeStats, streakWindow } from './stats.js';
import { PLAYBOOKS, REINFORCE_WINDOW, scheduleTimes } from './playbooks.js';
import { EXPERIMENTS, getExperiment, type Experiment, type Variant } from './experiments.js';
import { chooseArm, probabilityBest } from './policy.js';
import { PRICING, STAKE10_PRICING, choosePrice, type PriceDecision, type PricingPolicy } from './pricing.js';
import type { Pick } from '../engine/types.js';
import type { PaymentProvider } from '../payments/index.js';
import { pickMeta, type PlansView, type Publisher, type ResolutionListener, type Sender } from './publisher.js';
import { PLANS, PREMIUM, RENEWAL_GRACE_HOURS, REMINDER_HOURS, getPlan, type Plan } from './plans.js';
import { esc } from './text.js';
import { fmtShort, langOf, tx } from './i18n.js';
import type { StreakCardData } from '../images/streakCard.js';
import { PAID_PRODUCTS, PRODUCTS, comboCandidates, formatPrice, getProduct, productCandidates, usualPrice, type Product } from './products.js';

export interface SalesSettings {
  /** The user's own win run that triggers a sale (3 = after 3 wins in a row). */
  triggerRun: number;
  /**
   * Sell only to members who have shown they bet (funnel stage 3, the free winner). A member who
   * only watches gets one push to bet when their run is long enough, not the sale. Default: off.
   */
  bettorsOnly?: boolean;
  /** Friends who must join with a user's link for one free STAKE 10. */
  referralsPerGift?: number;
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
  /** Pricing policy per product (default: PRICING). */
  pricing?: Record<string, PricingPolicy>;
}

const FOLLOWUP_POLICY = 'followups';

/**
 * Sales logic (blueprint: rules engine + user states).
 *   free --(own run ≥ 3, after a win)--> warm-up --> offered --buy--> buyer
 *   buyer --win--> next offer at once   buyer --loss--> "guarantee?" --yes--> free STAKE 10
 *   offered --No / Not now--> sale stops (until the next win)
 * Products: STAKE 10 (single), SAFE SUPERODDS and MEGACUOTA (combos). First purchase is
 * always STAKE 10 at its lowest price; then the agent learns which product sells best.
 */
export class Sales implements ResolutionListener {
  constructor(
    private readonly repo: Repo,
    readonly publisher: Publisher,
    readonly sender: Sender,
    readonly payments: PaymentProvider,
    /** Fresh engine picks to build paid products from. */
    private readonly candidates: () => Promise<Pick[]>,
    private readonly settings: SalesSettings,
    /** Optional image renderers (kept out of core so tests need no image engine). */
    private readonly images?: { streak: (d: StreakCardData) => Buffer },
    /** Ready-made combos from the engine (Metrika doubles/trebles). */
    private readonly engineCombos: () => Promise<Pick[]> = async () => [],
  ) {}

  /** A message to the owners (set by the app): e.g. every guarantee that goes out. */
  notifyOwners?: (html: string) => Promise<void>;

  /**
   * Warm-up before a sale, as durable jobs (they survive a restart). Every step uses real data:
   *   1. the user's winning run   2. comments from members who won (skipped if none)
   *   3. "get ready" + the real cap   4. the offer itself
   */
  startWarmUp(sub: Subscriber, run: number): void {
    this.repo.cancelJobs(sub.id, 'warmup:');
    this.repo.setState(sub.id, 'warming');
    this.repo.logEvent(sub.id, 'warmup.started', { run });
    const d = this.settings.warmupDelayMs;
    const at = (n: number) => new Date(Date.now() + n * d);
    this.repo.addJob('warmup:streak', sub.id, { run }, at(0));
    this.repo.addJob('warmup:testimonials', sub.id, { run }, at(1));
    this.repo.addJob('warmup:ready', sub.id, { run }, at(2));
    this.repo.addJob('warmup:offer', sub.id, { run }, at(3));
  }

  /** Runs due jobs (warm-up steps, deliveries waiting for a pick). Called by a timer. */
  async processJobs(now = new Date()): Promise<number> {
    let done = 0;
    for (const job of this.repo.dueJobs(now)) {
      const sub = this.repo.getSubscriberById(job.subscriber_id);
      if (!sub || sub.status !== 'active') {
        this.repo.setJobStatus(job.id, 'cancelled');
        continue;
      }
      try {
        const payload = JSON.parse(job.payload) as Record<string, any>;
        const finished =
          job.kind === 'deliver'
            ? await this.runDeliverJob(sub, payload)
            : job.kind === 'daily10'
              ? await this.runDailyStake10(sub, now)
              : job.kind === 'premium:end'
                ? await this.runPremiumEnd(sub, now, payload)
                : job.kind === 'premium:remind'
                ? await this.runPremiumReminder(sub, now)
                : await this.runWarmUpStep(sub, job.kind, payload);
        if (finished) {
          this.repo.setJobStatus(job.id, 'done');
          done++;
        } else {
          this.repo.retryJob(job.id, new Date(now.getTime() + 10 * this.settings.timeUnitMs)); // not ready yet: check again later
        }
      } catch (e) {
        console.error(`job ${job.kind} #${job.id} failed`, e instanceof Error ? e.message : e);
        if (job.attempts >= 4) {
          this.repo.setJobStatus(job.id, 'failed');
          if (job.kind.startsWith('warmup:')) this.recoverStuck();
        } else {
          this.repo.retryJob(job.id, new Date(now.getTime() + 30_000));
        }
      }
    }
    return done;
  }

  private async runWarmUpStep(sub: Subscriber, kind: string, payload: Record<string, any>): Promise<boolean> {
    if (sub.state !== 'warming') return true; // the user moved on (bought, stopped): drop the step
    const run = Number(payload.run) || this.publisher.userStats(sub.id).run;
    const send = (html: string) => this.publisher.deliver(sub, null, 'text', () => this.sender.sendText(sub, html));
    const l = langOf(sub.language);

    if (kind === 'warmup:streak') {
      // The user's own record (everything they received). Phone-first: short lines, key facts in bold.
      const stats = this.publisher.userStats(sub.id);
      const lastRun = this.repo
        .userResolved(sub.id, Math.max(run, 1))
        .reverse()
        .map((p) => JSON.parse(p.snapshot) as Pick);
      const results = this.repo
        .userResolved(sub.id, 10)
        .reverse()
        .map((p) => p.status as 'won' | 'lost' | 'void');
      const html = [
        tx(l, `🔥 <b>${run} WINS IN A ROW</b>`, `🔥 <b>${run} VICTORIAS SEGUIDAS</b>`),
        '',
        ...lastRun.map((p) => `✅ <b>@${p.odds.toFixed(2)}</b>  ${esc(p.homeTeam)} – ${esc(p.awayTeam)}`),
        '',
        `📊 <b>${stats.wins}/${stats.total}</b> · <b>${stats.rate}%</b> ${tx(l, 'hit rate', 'de acierto')}`,
      ].join('\n');
      const data = { run, results, wins: stats.wins, total: stats.total, rate: stats.rate, lang: l };
      const image = this.images?.streak(data);
      if (image) {
        const key = `streak:${l}:${run}:${results.join('')}:${stats.wins}:${stats.total}`;
        await this.publisher.deliver(sub, null, 'text', () => this.sender.sendImage(sub, image, html, key));
      } else {
        await send(html);
      }
    } else if (kind === 'warmup:testimonials') {
      const testimonials = this.repo.approvedTestimonials(3);
      if (testimonials.length > 0) {
        await send(
          [
            tx(l, '💬 <b>THEY WON</b>', '💬 <b>ELLOS GANARON</b>'),
            '',
            ...testimonials.map((t) => {
              const pick = t.snapshot ? (JSON.parse(t.snapshot) as Pick) : null;
              const odds = pick ? ` · <b>✅ @${pick.odds.toFixed(2)}</b>` : '';
              return `“${esc(t.text)}”\n<i>${esc(t.author)}</i>${odds}`;
            }),
          ].join('\n\n'),
        );
      }
    } else if (kind === 'warmup:ready') {
      await send(
        [
          tx(l, '⏳ <b>GET READY</b>', '⏳ <b>PREPÁRATE</b>'),
          '',
          tx(l, 'Next: our <b>BEST PICK</b> of the day 🎯', 'A continuación: nuestro <b>MEJOR PICK</b> del día 🎯'),
          tx(l, `⚠️ Only <b>${this.settings.offerCap} places</b>. First come, first served.`, `⚠️ Solo <b>${this.settings.offerCap} plazas</b>. Por orden de llegada.`),
        ].join('\n'),
      );
    } else if (kind === 'warmup:offer') {
      await this.makeOffer(sub, 'streak', run);
      // makeOffer sets 'offered', or 'free' when nothing can be sold; never leave the user warming.
      if (this.repo.getSubscriberById(sub.id)?.state === 'warming') this.repo.setState(sub.id, 'free');
    }
    return true;
  }

  /**
   * Safety net (startup and after failures): nobody stays in a waiting state with nothing
   * scheduled. warming without warm-up jobs → free; recovery without a pick or a pending
   * delivery → buyer.
   */
  recoverStuck(): number {
    let fixed = 0;
    for (const sub of this.repo.subscribersInState('warming')) {
      if (this.repo.pendingJobs(sub.id, 'warmup:') === 0) {
        this.repo.setState(sub.id, 'free');
        fixed++;
      }
    }
    for (const sub of this.repo.subscribersInState('recovery')) {
      if (this.repo.pendingJobs(sub.id, 'deliver') === 0 && !this.repo.hasOpenFreebie(sub.id)) {
        this.repo.setState(sub.id, 'buyer');
        fixed++;
      }
    }
    return fixed;
  }

  async onResolved(e: Parameters<ResolutionListener['onResolved']>[0]): Promise<void> {
    const { publication, status } = e;
    const product = getProduct(publication.product);
    for (const id of e.subscriberIds) {
      const sub = this.repo.getSubscriberById(id);
      if (!sub || sub.status !== 'active') continue;

      if (product?.type === 'paid') {
        if (status === 'won') {
          // Won a paid product: ask what they thought of it, then try to sell the next one at once.
          this.repo.setState(sub.id, 'buyer');
          await this.askFeedback(sub, publication.id, product, 'won');
          await this.makeOffer(sub, 'after_win', this.publisher.userStats(sub.id).run);
        } else if (status === 'lost') {
          // Lost: the result reply already showed the record; now offer the guarantee, then ask what they thought.
          this.repo.setState(sub.id, 'buyer');
          await this.askGuarantee(sub, publication.id);
          await this.askFeedback(sub, publication.id, product, 'lost');
        } else {
          this.repo.setState(sub.id, 'buyer');
        }
        continue;
      }
      if (product) {
        // Recovery or gift pick: back to normal; a win is a chance to sell.
        this.repo.setState(sub.id, 'buyer');
        if (status === 'won') await this.makeOffer(sub, 'after_win', this.publisher.userStats(sub.id).run);
        continue;
      }
      // Free pick: when the user's own run is long enough and no offer is open, warm up and sell.
      if (this.isPremium(sub)) continue; // subscribers already get everything, STAKE 10 included
      if (this.repo.flag('sales_paused')) continue; // admin switch
      if (status !== 'won' || ['warming', 'recovery'].includes(sub.state) || this.repo.hasOpenOffer(sub.id)) continue;
      const run = this.publisher.userStats(sub.id).run;
      if (run < this.settings.triggerRun) continue;
      // The sale is for the free winner (stage 3): someone who bets and is winning. A member who
      // only watches (stage 1) is first pushed to bet; selling comes once they say they play.
      if (this.settings.bettorsOnly && !this.repo.hasBet(sub.id)) {
        await this.nudgeToBet(sub, run);
        continue;
      }
      this.startWarmUp(sub, run);
    }
  }

  // --- Stage 1 → 2: the push to bet -------------------------------------------------------

  /**
   * To a member on a winning run who has never said they bet: their run and one question,
   * "did you play them?". At most once every 3 days, so a longer run does not repeat it.
   */
  private async nudgeToBet(sub: Subscriber, run: number): Promise<void> {
    if (this.repo.hasEventSince(sub.id, 'nudge.bet', new Date(Date.now() - 3 * 86_400_000))) return;
    const l = langOf(sub.language);
    const html = [
      tx(l, `🔥 <b>${run} WINS IN A ROW</b>`, `🔥 <b>${run} VICTORIAS SEGUIDAS</b>`),
      tx(l, `Your last <b>${run} picks</b> won.`, `Tus últimos <b>${run} picks</b> han ganado.`),
      '',
      tx(l, '<b>Did you play them?</b>', '<b>¿Los jugaste?</b>'),
    ].join('\n');
    const ok = await this.publisher.deliver(
      sub,
      null,
      'text',
      () =>
        this.sender.sendText(sub, html, [
          { text: tx(l, '✅ Yes, I played them', '✅ Sí, los jugué'), data: 'bet:yes' },
          { text: tx(l, '👀 Not yet', '👀 Todavía no'), data: 'bet:no' },
        ]),
      { what: 'nudge.bet', run },
    );
    if (ok) this.repo.logEvent(sub.id, 'nudge.bet', { run });
  }

  /**
   * Answer to "did you play them?". Yes → they are a free winner: if the run still holds, this
   * is the moment to sell. Not yet → how to tell us next time; no selling.
   */
  async answerBet(sub: Subscriber, yes: boolean): Promise<void> {
    const l = langOf(sub.language);
    const send = (html: string) => this.publisher.deliver(sub, null, 'text', () => this.sender.sendText(sub, html));
    if (!yes) {
      this.repo.logEvent(sub.id, 'bet.not_yet', {});
      await send(tx(l, '👍 The next pick is on its way. When you play it, tap <b>👍 I’m in</b>.', '👍 El próximo pick está en camino. Cuando lo apuestes, pulsa <b>👍 La juego</b>.'));
      return;
    }
    if (this.repo.hasEventSince(sub.id, 'bet.confirmed', new Date(Date.now() - 60_000))) return; // a second tap
    this.repo.logEvent(sub.id, 'bet.confirmed', {});
    const run = this.publisher.userStats(sub.id).run;
    const fresh = this.repo.getSubscriberById(sub.id) ?? sub;
    const canSell = run >= this.settings.triggerRun && !this.isPremium(fresh) && !this.repo.flag('sales_paused') && !['warming', 'recovery'].includes(fresh.state) && !this.repo.hasOpenOffer(fresh.id);
    if (canSell) this.startWarmUp(fresh, run);
    else await send(tx(l, '🙌 <b>Well played!</b> On to the next one.', '🙌 <b>¡Bien jugado!</b> Vamos a por el siguiente.'));
  }

  // --- Premium subscription ------------------------------------------------------------

  isPremium(sub: Subscriber): boolean {
    return !!this.repo.activeSubscription(sub.id);
  }

  /**
   * /subscription. Premium active → its status only (plan, renewal or end date, days left) with
   * "Cancel auto-renewal" or "Keep Premium"; no checkout is created just to look.
   * Not active (or `buy`) → the plans: Weekly and Monthly renew automatically, the 1-day pass is one-time.
   */
  async showPlans(sub: Subscriber, reason: PlansView['reason'] = 'menu', now = new Date(), opts: { buy?: boolean } = {}): Promise<void> {
    const access = this.repo.activeSubscription(sub.id, now);
    const r = this.repo.renewingRecurring(sub.id);
    const renewingPlan = r ? getPlan(r.plan_id) : undefined;
    const renewing = r && renewingPlan && access ? { plan: renewingPlan, nextCharge: r.current_period_end ?? access.ends_at, pastDue: r.status === 'past_due' } : undefined;
    const plans: PlansView['plans'] = [];
    if (!access || (opts.buy && !renewing)) {
      for (const plan of PLANS) {
        // One open offer per plan; a new one if this user already bought the current one (renewal).
        let offer = this.repo.activeOffer(plan.id, 'subscription');
        if (!offer || this.repo.hasPurchased(offer.id, sub.id)) {
          offer = this.repo.createOffer({
            product_id: plan.id,
            price: plan.price,
            currency: plan.currency,
            cap: 1_000_000,
            deadline: new Date(Date.now() + 24 * 3600_000).toISOString(),
            reason: 'subscription',
          });
        }
        this.repo.insertDecision(sub.id, offer.id, 'plan', plan.id);
        const price = formatPrice(plan.price, plan.currency);
        const l = langOf(sub.language);
        const label = l === 'es' ? ({ 'premium-week': 'Semanal', 'premium-month': 'Mensual', 'premium-day': 'Pase de 1 día' }[plan.id] ?? plan.label) : plan.label;
        const checkout = plan.recurring
          ? await this.payments.subscribeButton(offer, sub, plan, `${label} – ${price}/${plan.days === 7 ? tx(l, 'week', 'semana') : tx(l, 'month', 'mes')}`)
          : await this.payments.checkoutButton(offer, sub, `${label} – ${price}`, plan.price);
        plans.push({ plan, offerId: offer.id, checkout });
      }
    }
    const activeUntil = access?.ends_at;
    await this.publisher.deliver(sub, null, 'offer', () => this.sender.sendPlans(sub, { reason, activeUntil, renewing, plans }), {
      what: 'plans',
      reason,
      active: !!activeUntil,
      renewing: !!renewing,
    });
  }

  /** Admin: give Premium for some days without a payment (courtesy, test, compensation). */
  async grantPremium(sub: Subscriber, days: number): Promise<void> {
    await this.activateSubscription(sub, { id: 'premium-grant', label: `${days} days`, days, price: 0, currency: 'EUR', recurring: false }, 'admin');
  }

  /**
   * Payment confirmed for a plan: start (or extend) Premium and deliver what it includes.
   * Recurring plans pass the period end the provider charged for (`endsAt`) and the agreement.
   */
  async activateSubscription(
    sub: Subscriber,
    plan: Omit<Plan, 'id'> & { id: string },
    provider = this.payments.name,
    opts: { endsAt?: Date; recurringId?: number; renewal?: boolean; now?: Date } = {},
  ): Promise<void> {
    const now = opts.now ?? new Date();
    const wasPremium = !!this.repo.activeSubscription(sub.id, now);
    const s =
      opts.endsAt && opts.recurringId
        ? this.repo.addSubscriptionPeriod({ subscriberId: sub.id, planId: plan.id, endsAt: opts.endsAt, amount: plan.price, currency: plan.currency, provider, recurringId: opts.recurringId }, now)
        : this.repo.addSubscription({ subscriberId: sub.id, planId: plan.id, days: plan.days, amount: plan.price, currency: plan.currency, provider }, now);
    // Leave any pay-per-pick sale in progress: the subscriber now has it all.
    this.repo.cancelJobs(sub.id, 'warmup:');
    this.repo.setState(sub.id, 'buyer');
    this.repo.logEvent(sub.id, 'subscription.started', {
      plan: plan.id,
      days: plan.days,
      amount: plan.price,
      endsAt: s.ends_at,
      renewal: wasPremium,
      recurring: !!opts.recurringId,
    });
    const until = fmtShort(s.ends_at);
    const price = formatPrice(plan.price, plan.currency);
    const l = langOf(sub.language);
    const lines = opts.renewal
      ? [
          tx(l, '🔁 <b>PREMIUM RENEWED</b>', '🔁 <b>PREMIUM RENOVADO</b>'),
          '',
          `✅ <b>${price}</b>`,
          tx(l, '📅 Next renewal: ', '📅 Próxima renovación: ') + `<b>${until}</b>`,
          '',
          tx(l, '<i>Manage it: /subscription</i>', '<i>Gestiónalo en /subscription</i>'),
        ]
      : [
          wasPremium && !opts.recurringId ? tx(l, '💎 <b>PREMIUM EXTENDED</b>', '💎 <b>PREMIUM AMPLIADO</b>') : tx(l, '💎 <b>WELCOME TO PREMIUM</b>', '💎 <b>BIENVENIDO A PREMIUM</b>'),
          '',
          tx(l, `✅ Up to <b>${PREMIUM.dailyPickCap} picks</b> every day`, `✅ Hasta <b>${PREMIUM.dailyPickCap} picks</b> cada día`),
          tx(l, '✅ <b>1 STAKE 10</b> every day, included', '✅ <b>1 STAKE 10</b> cada día, incluido'),
          ...(opts.recurringId
            ? [
                tx(l, '🔁 Renews automatically: ', '🔁 Se renueva automáticamente: ') + `<b>${until}</b> · <b>${price}</b>`,
                '',
                tx(l, '<i>Cancel the renewal anytime: /subscription</i>', '<i>Cancela la renovación cuando quieras: /subscription</i>'),
              ]
            : [tx(l, '📅 Active until ', '📅 Activo hasta el ') + `<b>${until}</b>`]),
        ];
    await this.publisher.deliver(sub, null, 'text', () => this.sender.sendText(sub, lines.join('\n')));
    // The plan-end check, the reminder the day before, the daily STAKE 10 (first one now) and today's open picks.
    this.scheduleEnd(sub, s.ends_at, now);
    if (!wasPremium) {
      this.repo.cancelJobs(sub.id, 'daily10');
      this.repo.addJob('daily10', sub.id, {}, new Date());
      await this.publisher.sendOwedPicks();
    }
  }

  /** (Re)schedules the end-of-access check and the reminder the day before. */
  private scheduleEnd(sub: Subscriber, endsAt: string, now: Date, payload: Record<string, unknown> = {}): void {
    this.repo.cancelJobs(sub.id, 'premium:end');
    this.repo.cancelJobs(sub.id, 'premium:remind');
    const end = new Date(endsAt);
    this.repo.addJob('premium:end', sub.id, payload, end);
    const remindAt = new Date(end.getTime() - REMINDER_HOURS * 3600_000);
    if (remindAt.getTime() > now.getTime() + 3600_000) this.repo.addJob('premium:remind', sub.id, {}, remindAt);
  }

  /**
   * Premium stops now (owner revoke, suspension, dispute, refund, unpaid renewal):
   * access ends, the daily STAKE 10 stops, the member is told why.
   */
  async stopPremium(sub: Subscriber, why: string, now = new Date(), opts: { showPlans?: boolean } = {}): Promise<void> {
    this.repo.endAccess(sub.id, now);
    this.repo.cancelJobs(sub.id, 'daily10');
    this.repo.cancelJobs(sub.id, 'premium:end');
    this.repo.cancelJobs(sub.id, 'premium:remind');
    this.repo.logEvent(sub.id, 'subscription.ended', { why });
    await this.publisher.deliver(sub, null, 'text', () => this.sender.sendText(sub, why));
    if (opts.showPlans) await this.showPlans(sub, 'ended', now);
  }

  /** One STAKE 10 a day while Premium is active. Returns false when no pick fits yet (checked again later). */
  private async runDailyStake10(sub: Subscriber, now: Date): Promise<boolean> {
    if (!this.repo.activeSubscription(sub.id, now)) return true; // plan ended: stop
    if (!this.repo.deliveredToday(sub.id, PRODUCTS.daily10.id)) {
      if (!(await this.tryDeliver(sub, PRODUCTS.daily10))) return false;
    }
    // Next one tomorrow (UTC), as soon as a pick fits.
    const tomorrow = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 5));
    this.repo.addJob('daily10', sub.id, {}, tomorrow);
    return true;
  }

  /**
   * Access ended. Not renewing → say so and show the plans. Renewing but the payment has not
   * arrived → a grace period (the provider retries); still unpaid after it → the renewal is
   * cancelled at the provider and Premium stops.
   */
  private async runPremiumEnd(sub: Subscriber, now: Date, payload: Record<string, any> = {}): Promise<boolean> {
    if (this.repo.activeSubscription(sub.id, now)) return true; // extended meanwhile
    const r = this.repo.renewingRecurring(sub.id);
    if (r && !payload.grace) {
      const plan = getPlan(r.plan_id);
      const until = new Date(now.getTime() + RENEWAL_GRACE_HOURS * 3600_000);
      this.repo.addSubscriptionPeriod({ subscriberId: sub.id, planId: 'premium-grace', endsAt: until, amount: 0, currency: plan?.currency ?? 'EUR', provider: r.provider, recurringId: r.id }, now);
      this.repo.logEvent(sub.id, 'subscription.grace', { recurring: r.id, until: until.toISOString() });
      this.scheduleEnd(sub, until.toISOString(), now, { grace: true });
      return true;
    }
    if (r && payload.grace) {
      try {
        await this.payments.cancelRecurring(r);
      } catch (e) {
        console.error(`cancel unpaid subscription ${r.session_id} failed`, e instanceof Error ? e.message : e);
      }
      this.repo.updateRecurring(r.id, { status: 'canceled', renews: 0, cancel_reason: 'unpaid', canceled_at: now.toISOString() });
      const l = langOf(sub.language);
      await this.stopPremium(
        sub,
        [
          tx(l, '⛔ <b>PREMIUM STOPPED</b>', '⛔ <b>PREMIUM DETENIDO</b>'),
          '',
          tx(l, 'Your renewal payment did not go through.', 'No hemos podido cobrar tu renovación.'),
          tx(l, 'Subscribe again anytime with /subscription.', 'Vuelve a suscribirte cuando quieras con /subscription.'),
        ].join('\n'),
        now,
      );
      return true;
    }
    this.repo.cancelJobs(sub.id, 'daily10');
    this.repo.logEvent(sub.id, 'subscription.ended', {});
    await this.showPlans(sub, 'ended', now);
    return true;
  }

  /** The day before: renews tomorrow (and how much), or ends tomorrow. */
  private async runPremiumReminder(sub: Subscriber, now: Date): Promise<boolean> {
    const access = this.repo.activeSubscription(sub.id, now);
    if (!access) return true;
    const r = this.repo.renewingRecurring(sub.id);
    const plan = r ? getPlan(r.plan_id) : undefined;
    const when = fmtShort(access.ends_at);
    const l = langOf(sub.language);
    const text =
      r && plan
        ? [
            tx(l, '🔁 <b>Your Premium renews tomorrow</b>', '🔁 <b>Tu Premium se renueva mañana</b>'),
            `📅 ${when} · <b>${formatPrice(plan.price, plan.currency)}</b>`,
            '',
            tx(l, '<i>Nothing to do. To stop it: /subscription</i>', '<i>No tienes que hacer nada. Para cancelarlo: /subscription</i>'),
          ]
        : [tx(l, '⏳ <b>Your Premium ends tomorrow</b>', '⏳ <b>Tu Premium termina mañana</b>'), `📅 ${when}`, '', tx(l, 'Keep it: /subscription', 'Mantenlo: /subscription')];
    this.repo.logEvent(sub.id, 'subscription.reminder', { renewing: !!r });
    await this.publisher.deliver(sub, null, 'text', () => this.sender.sendText(sub, text.join('\n')));
    return true;
  }

  // --- Guarantee: after a lost paid product, a free STAKE 10 if the user wants it ---------

  async askGuarantee(sub: Subscriber, publicationId: number): Promise<void> {
    if (!this.repo.offerGuarantee(sub.id, publicationId)) return;
    this.repo.logEvent(sub.id, 'guarantee.offered', { publicationId });
    await this.publisher.deliver(sub, null, 'text', () =>
      this.sender.sendText(sub, tx(langOf(sub.language), '🔐 <b>Do you want your guarantee?</b>\nWe send you a <b>STAKE 10</b>, free.', '🔐 <b>¿Quieres tu garantía?</b>\nTe enviamos un <b>STAKE 10</b> gratis.'), [
        { text: tx(langOf(sub.language), '✅ Yes, send it', '✅ Sí, envíamelo'), data: `guar:${publicationId}:yes` },
        { text: tx(langOf(sub.language), 'No, thanks', 'No, gracias'), data: `guar:${publicationId}:no` },
      ]),
    );
  }

  async answerGuarantee(sub: Subscriber, publicationId: number, yes: boolean): Promise<void> {
    if (!this.repo.claimGuarantee(sub.id, publicationId, yes)) return; // already answered
    this.repo.logEvent(sub.id, yes ? 'guarantee.claimed' : 'guarantee.declined', { publicationId });
    if (!yes) {
      await this.publisher.deliver(sub, null, 'text', () => this.sender.sendText(sub, tx(langOf(sub.language), '👍 OK. The next win is coming.', '👍 De acuerdo. La próxima victoria está en camino.')));
      return;
    }
    this.repo.setState(sub.id, 'recovery');
    await this.publisher.deliver(sub, null, 'text', () => this.sender.sendText(sub, tx(langOf(sub.language), '🔐 <b>Guarantee activated.</b> Here is your free <b>STAKE 10</b>:', '🔐 <b>Garantía activada.</b> Aquí tienes tu <b>STAKE 10</b> gratis:')));
    await this.deliverProduct(sub, PRODUCTS.recovery);
  }

  // --- Referrals: 1 free STAKE 10 for every N friends who join with the user's link ------

  async onReferralQualified(referrerId: number): Promise<void> {
    const referrer = this.repo.getSubscriberById(referrerId);
    if (!referrer || referrer.status !== 'active') return;
    const per = this.settings.referralsPerGift ?? 3;
    const joined = this.repo.qualifiedReferrals(referrerId);
    const earned = Math.floor(joined / per);
    this.repo.logEvent(referrerId, 'referral.joined', { joined });
    const send = (html: string) => this.publisher.deliver(referrer, null, 'text', () => this.sender.sendText(referrer, html));
    if (this.repo.referralGifts(referrerId) >= earned) {
      await send(tx(langOf(referrer.language), `👥 A friend joined with your link: <b>${joined % per}/${per}</b> to your next free <b>STAKE 10</b>.`, `👥 Un amigo ha entrado con tu enlace: <b>${joined % per}/${per}</b> para tu próximo <b>STAKE 10</b> gratis.`));
      return;
    }
    while (this.repo.referralGifts(referrerId) < earned) {
      this.repo.addReferralGift(referrerId);
      this.repo.logEvent(referrerId, 'referral.gift', { joined });
      await send(tx(langOf(referrer.language), `🎁 <b>${per} friends joined with your link!</b> Here is your free <b>STAKE 10</b>:`, `🎁 <b>¡${per} amigos han entrado con tu enlace!</b> Aquí tienes tu <b>STAKE 10</b> gratis:`));
      await this.deliverProduct(referrer, PRODUCTS.gift);
    }
  }

  /**
   * Which product to offer and with which pick/combo. First purchase ever: STAKE 10 (cheap way in).
   * Otherwise the product experiment chooses among the products that have a pick available now.
   */
  private async chooseProduct(sub: Subscriber): Promise<{ product: Product; pick: Pick } | null> {
    const available: Array<{ product: Product; pick: Pick }> = [];
    for (const id of PAID_PRODUCTS) {
      const product = PRODUCTS[id];
      const pick = await this.choosePick(sub, product);
      if (pick) available.push({ product, pick });
    }
    if (available.length === 0) return null;
    const stake10 = available.find((a) => a.product.id === 'stake10');
    if (this.repo.purchasesBy(sub.id) === 0) return stake10 ?? available[0]!;
    if (available.length === 1) return available[0]!;
    const exp = getExperiment('product', this.experiments);
    if (!exp) return stake10 ?? available[0]!;
    const ids = new Set(available.map((a) => a.product.id));
    const variants = exp.variants.filter((v) => v.product && ids.has(v.product as Product['id']));
    const byArm = new Map(this.repo.armStats(exp.id).map((r) => [r.arm, r]));
    const arm =
      exp.mode === 'ab'
        ? variants[Math.floor(Math.random() * variants.length)]!.id
        : chooseArm(
            variants.map((v) => ({ arm: v.id, successes: byArm.get(v.id)?.bought ?? 0, failures: byArm.get(v.id)?.failed ?? 0 })),
            Math.random,
            Object.fromEntries(variants.map((v) => [v.id, v.price ?? 1])),
          );
    const chosen = variants.find((v) => v.id === arm)?.product;
    return available.find((a) => a.product.id === chosen) ?? stake10 ?? available[0]!;
  }

  async makeOffer(sub: Subscriber, reason: Offer['reason'], run: number): Promise<void> {
    if (this.isPremium(sub)) return; // no pay-per-pick sales while Premium is active
    if (this.repo.flag('sales_paused')) {
      if (sub.state === 'warming') this.repo.setState(sub.id, 'free');
      return; // admin switch: no automatic offers
    }
    const choice = await this.chooseProduct(sub);
    if (!choice) {
      // Nothing to sell right now (no pick fits any product): no offer rather than a promise we can't keep.
      if (sub.state === 'warming') this.repo.setState(sub.id, 'free');
      return;
    }
    const { product, pick } = choice;
    const offer =
      // An offer that many members share, but never one that is about to close: whoever gets it
      // has at least half of the offer's time, so the deadline is real and the follow-ups fit.
      this.repo.activeOffer(product.id, reason, new Date(), (this.settings.offerMinutes * this.settings.timeUnitMs) / 2) ??
      this.repo.createOffer({
        product_id: product.id,
        price: product.price,
        currency: product.currency,
        cap: this.settings.offerCap,
        deadline: new Date(Date.now() + this.settings.offerMinutes * this.settings.timeUnitMs).toISOString(),
        reason,
      });
    this.repo.insertDecision(sub.id, offer.id, 'product', product.id);
    // A/B tests: this user's headline and price for this offer.
    const copy = this.assignVariant(sub, offer, 'offer-copy');
    this.repo.reservePick(sub.id, offer.id, pick);
    this.setPrice(sub, offer);
    const price = this.priceFor(sub, offer);
    const checkout = await this.payments.checkoutButton(offer, sub, `${tx(langOf(sub.language), 'Get', 'Quiero')} ${product.name} – ${formatPrice(price, offer.currency)}`, price);
    const taken = this.repo.purchaseCount(offer.id);
    const headline = (langOf(sub.language) === 'es' ? (copy?.headlineEs ?? copy?.headline) : copy?.headline)?.replace('{run}', String(run));
    const referencePrice = this.referencePrice(product);
    const ok = await this.publisher.deliver(
      sub,
      null,
      'offer',
      () => {
        const s = this.publisher.userStats(sub.id);
        const record = { wins: s.wins, total: s.total, run: s.run };
        return this.sender.sendOffer(sub, offer, product, { run, taken, checkout, price, headline, referencePrice, odds: pick.odds, legs: pick.legs?.length, record });
      },
      { offerId: offer.id, product: product.id, price, referencePrice, reason, run, headline: copy?.id, pickOdds: pick.odds, purchasesBefore: this.repo.purchasesBy(sub.id) },
    );
    if (ok) {
      this.repo.setState(sub.id, 'offered');
      this.repo.markOffered(sub.id); // free picks wait: the chat is left to the sale
      this.scheduleFollowups(sub, offer);
    }
  }

  /**
   * The usual price shown struck through: the top of the product's price ladder. With real
   * payments it is shown only if someone really paid it in the last 30 days.
   */
  referencePrice(product: Product): number | undefined {
    const usual = usualPrice(product);
    if (!usual) return undefined;
    if (this.payments.simulated) return usual;
    return this.repo.soldAtPrice(product.id, usual) ? usual : undefined;
  }

  /** Payment confirmed (simulated button or Kunfupay webhook). */
  /**
   * `paid: true` = money was really taken (Kunfupay confirmed it): always deliver, even if the
   * offer closed or filled up while the buyer was paying.
   */
  async confirmPurchase(sub: Subscriber, offerId: number, paymentRef: string | null, opts: { paid?: boolean } = {}): Promise<string> {
    const offer = this.repo.getOffer(offerId);
    const l = langOf(sub.language);
    if (!offer) return tx(l, 'Offer not found.', 'Oferta no encontrada.');
    if (this.repo.hasPurchased(offer.id, sub.id)) return tx(l, 'You already bought this one.', 'Ya has comprado esta oferta.');
    if (!opts.paid && Date.parse(offer.deadline) <= Date.now()) return tx(l, 'This offer has closed.', 'Esta oferta ya ha cerrado.');
    if (!opts.paid && this.repo.purchaseCount(offer.id) >= offer.cap) return tx(l, 'This offer is sold out.', 'Esta oferta está agotada.');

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
    this.repo.logEvent(sub.id, 'purchase', {
      offerId: offer.id,
      product: offer.product_id,
      amount: this.priceFor(sub, offer),
      currency: offer.currency,
      provider: this.payments.name,
      minutesAfterOffer: Math.round((Date.now() - Date.parse(offer.created_at.replace(' ', 'T') + 'Z')) / 60_000),
    });
    const plan = getPlan(offer.product_id);
    if (plan) {
      await this.activateSubscription(sub, plan);
      return tx(l, 'Payment confirmed ✅', 'Pago confirmado ✅');
    }
    const product = getProduct(offer.product_id) ?? PRODUCTS.stake10;
    if (opts.paid) {
      await this.publisher.deliver(sub, null, 'text', () =>
        this.sender.sendText(sub, tx(l, `✅ <b>Payment received.</b> Here is your ${esc(product.name)}.`, `✅ <b>Pago recibido.</b> Aquí tienes tu ${esc(product.name)}.`)),
      );
    }
    await this.deliverProduct(sub, product, offer.id);
    return tx(l, 'Payment confirmed ✅', 'Pago confirmado ✅');
  }

  // --- Feedback after the sale (owner, 2026-12-11) ---------------------------------------

  /**
   * Once a paid pick has settled, won or lost, its buyer is asked what they thought of it: five
   * star buttons, then one written message. It is for the owners only and never shown to other
   * members. Asked once per paid pick.
   */
  async askFeedback(sub: Subscriber, publicationId: number, product: Product, result: 'won' | 'lost'): Promise<void> {
    const id = this.repo.askFeedback(sub.id, publicationId, product.id, result);
    if (id === null) return; // already asked about this pick
    const l = langOf(sub.language);
    await this.publisher.deliver(
      sub,
      null,
      'text',
      () =>
        this.sender.sendText(
          sub,
          tx(l, `⭐ <b>How was your ${esc(product.name)}?</b>\nRate it from 1 to 5.`, `⭐ <b>¿Qué te ha parecido tu ${esc(product.name)}?</b>\nPuntúalo del 1 al 5.`),
          [1, 2, 3, 4, 5].map((n) => ({ text: `${n} ⭐`, data: `fb:${id}:${n}` })),
        ),
      { what: 'feedback.ask', feedbackId: id, product: product.id, result },
    );
  }

  /**
   * The member tapped their stars. Returns the text that replaces the post (their stars and the
   * invitation to write why), or null when the request is not theirs or they already wrote.
   */
  rateFeedback(sub: Subscriber, id: number, stars: number): { html: string; feedback: Feedback } | null {
    if (!Number.isInteger(stars) || stars < 1 || stars > 5) return null;
    if (!this.repo.rateFeedback(id, sub.id, stars)) return null;
    this.repo.setAwaiting(sub.id, `feedback:${id}`);
    this.repo.logEvent(sub.id, 'feedback.rated', { feedbackId: id, stars });
    const l = langOf(sub.language);
    const html = tx(
      l,
      `${'⭐'.repeat(stars)} <b>Thanks for your rating.</b>\n\n✍️ <b>Tell us why</b> in one message. Only our team reads it.`,
      `${'⭐'.repeat(stars)} <b>Gracias por tu valoración.</b>\n\n✍️ <b>Cuéntanos por qué</b> en un solo mensaje. Solo lo lee nuestro equipo.`,
    );
    return { html, feedback: this.repo.getFeedback(id)! };
  }

  /**
   * What the member wrote after their stars. Null when no rating is waiting for a message: then it
   * is ordinary text. A rating waits one day; after that what the member writes is something else.
   */
  writeFeedback(sub: Subscriber, text: string, now = Date.now()): Feedback | null {
    const id = Number(/^feedback:(\d+)$/.exec(sub.awaiting ?? '')?.[1]);
    if (!id) return null;
    this.repo.setAwaiting(sub.id, null);
    const fb = this.repo.getFeedback(id);
    if (!fb || fb.subscriber_id !== sub.id || !fb.rated_at) return null;
    if (now - Date.parse(fb.rated_at.replace(' ', 'T') + 'Z') > 86_400_000) return null;
    if (!this.repo.writeFeedback(id, sub.id, text.slice(0, 1000))) return null;
    this.repo.logEvent(sub.id, 'feedback.written', { feedbackId: id, chars: text.length });
    return this.repo.getFeedback(id)!;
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
    const policies = this.settings.pricing ?? PRICING;
    const decision = choosePrice(
      {
        purchases: this.repo.purchasesBy(sub.id, offer.product_id),
        userRun: computeStats(this.repo.userPaidResults(sub.id)).run,
        odds: this.repo.getReservedPick(sub.id, offer.id)?.odds,
      },
      policies[offer.product_id] ?? STAKE10_PRICING,
    );
    this.repo.insertDecision(sub.id, offer.id, 'price', `p${decision.price}`);
    return decision;
  }

  /** Best eligible picks (or combos) for the product; buyers are split across them by user. */
  private async choosePick(sub: Subscriber, product: Product): Promise<Pick | undefined> {
    const fresh = (await this.candidates()).filter((p) => {
      const pub = this.repo.getPublicationByPick(p.id);
      // Never reuse a free pick as a paid single. The guarantee may (owner, 2026-12-12): it is
      // owed, and waiting hours for a STAKE 10 nobody has seen is worse than one sent for free.
      return !pub || pub.product === product.id || product.id === 'recovery';
    });
    const picks =
      product.kind === 'combo'
        ? comboCandidates(product, await this.engineCombos().catch(() => []), await this.candidates())
        : productCandidates(product, fresh);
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
    if (!fresh) return; // offer shown again (e.g. after "Yes"): keep the running playbook
    const pb = PLAYBOOKS.find((p) => p.id === variant?.playbook);
    const now = Date.now();
    const deadline = Date.parse(offer.deadline);
    const steps = pb ? scheduleTimes(pb, now, deadline, this.settings.timeUnitMs) : [];
    // Never an offer left alone: one reinforcement 15 to 25 minutes after it is posted. Every
    // playbook has one; if it did not fit (or there is no playbook), a reminder goes in that window.
    const unit = this.settings.timeUnitMs;
    const inWindow = (at: number) => at >= now + REINFORCE_WINDOW.from * unit && at <= now + REINFORCE_WINDOW.to * unit;
    if (!steps.some((s) => inWindow(s.at))) {
      const at = Math.min(now + 20 * unit, now + (deadline - now) / 2); // an offer shorter than usual: half-way
      steps.push({ kind: 'expiring', at });
      steps.sort((a, b) => a.at - b.at);
    }
    steps.forEach((step, i) => this.repo.scheduleFollowup(sub.id, offer.id, i, step.kind, new Date(step.at)));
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
            revenuePerOffer: conversion * (v.price ?? PRODUCTS.stake10.prices[1]!),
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
      if (ok) this.repo.logEvent(sub!.id, 'sent.followup', { offerId: offer!.id, kind: f.kind, step: f.step });
      if (ok) sent++;
    }
    return sent;
  }

  private async sendFollowup(sub: Subscriber, offer: Offer, kind: Followup['kind'], now: Date): Promise<boolean> {
    const product = getProduct(offer.product_id) ?? PRODUCTS.stake10;
    const text = (html: string, buttons?: Array<{ text: string; data?: string; url?: string }>) =>
      this.publisher.deliver(sub, null, 'text', () => this.sender.sendText(sub, html, buttons));

    const l = langOf(sub.language);
    if (kind === 'interest') {
      return text(tx(l, `🤔 <b>Interested in ${esc(product.name)}?</b>`, `🤔 <b>¿Te interesa ${esc(product.name)}?</b>`), [
        { text: tx(l, '✅ Yes', '✅ Sí'), data: `interest:${offer.id}:yes` },
        { text: '❌ No', data: `interest:${offer.id}:no` },
      ]);
    }
    if (kind === 'record') {
      // Real record: this product's own results once it has 3+, otherwise the free picks.
      const own = this.repo.productResults(product.id, 12);
      const ownStats = computeStats(own);
      const useOwn = ownStats.total >= 3;
      const st = useOwn ? ownStats : computeStats(streakWindow(this.repo.userResolved(sub.id, 500)));
      if (st.total === 0) return false;
      const what = useOwn ? `${esc(product.name)} ` : '';
      return text(tx(l, `🏆 We won <b>${st.wins}/${st.total}</b> of our last ${what}picks`, `🏆 Hemos ganado <b>${st.wins}/${st.total}</b> de nuestros últimos picks${what ? ` de ${what.trim()}` : ''}`));
    }
    // expiring
    const minutes = Math.max(1, Math.round((Date.parse(offer.deadline) - now.getTime()) / 60_000));
    const left = offer.cap - this.repo.purchaseCount(offer.id);
    const price = this.priceFor(sub, offer);
    const checkout = await this.payments.checkoutButton(offer, sub, `${tx(langOf(sub.language), 'Get', 'Quiero')} ${product.name} – ${formatPrice(price, offer.currency)}`, price);
    return text(
      [tx(l, `⏰ <b>EXPIRING IN ${minutes} MIN</b>`, `⏰ <b>CIERRA EN ${minutes} MIN</b>`), tx(l, `👥 Only <b>${left}</b> places left`, left === 1 ? '👥 Solo queda <b>1</b> plaza' : `👥 Solo quedan <b>${left}</b> plazas`)].join('\n'),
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
    this.repo.logEvent(sub.id, 'interest.answered', { offerId, yes });
    if (!yes) return this.decline(sub, offerId);
    const product = getProduct(offer.product_id) ?? PRODUCTS.stake10;
    const price = this.priceFor(sub, offer);
    const checkout = await this.payments.checkoutButton(offer, sub, `${tx(langOf(sub.language), 'Get', 'Quiero')} ${product.name} – ${formatPrice(price, offer.currency)}`, price);
    await this.publisher.deliver(sub, null, 'text', () =>
      this.sender.sendText(sub, tx(langOf(sub.language), `👍 <b>Great!</b> Get your <b>${esc(product.name)}</b> here 👇`, `👍 <b>¡Genial!</b> Consigue tu <b>${esc(product.name)}</b> aquí 👇`), [
        { text: checkout.text, url: checkout.url, data: checkout.data },
      ]),
    );
  }

  async decline(sub: Subscriber, offerId?: number): Promise<void> {
    if (offerId) {
      this.repo.cancelFollowups(sub.id, offerId);
      this.repo.setDecisionOutcome(sub.id, offerId, 'no');
    }
    this.repo.logEvent(sub.id, 'offer.declined', { offerId });
    this.repo.setState(sub.id, 'slowed'); // the sale stops; the next win can start a new one
    await this.publisher.deliver(sub, null, 'text', () =>
      this.sender.sendText(sub, tx(langOf(sub.language), '👍 <b>Understood.</b> You can keep winning, although slower, with the free picks.', '👍 <b>Entendido.</b> Puedes seguir ganando, aunque más despacio, con los picks gratis.')),
    );
  }

  /** The pick reserved for this offer if it can still be bet on, else a fresh one. Sends it; false if none fits. */
  private async tryDeliver(sub: Subscriber, product: Product, offerId?: number, waitedSince?: number): Promise<boolean> {
    const reserved = offerId ? this.repo.getReservedPick(sub.id, offerId) : undefined;
    const stillOpen = reserved && (reserved.legs ?? [reserved]).every((l) => Date.parse(l.kickoffAt) > Date.now() + 10 * 60_000);
    const pick = stillOpen ? reserved : await this.choosePick(sub, product);
    if (!pick) return false;
    const existing = this.repo.getPublicationByPick(pick.id);
    const publicationId = existing?.id ?? this.repo.insertPublication(pick, `paid-${product.id}`, product.id);
    if (pick.legs?.length) this.repo.insertComboLegs(publicationId, pick.legs.map((l) => l.id));
    const sent = await this.publisher.deliver(sub, publicationId, 'pick', () => this.sender.sendPick(sub, pick, product), pickMeta(pick, product.id));
    if (sent && product.id === 'recovery') await this.guaranteeSent(sub, pick, waitedSince);
    return sent;
  }

  /** The owners hear about every guarantee that goes out (owner, 2026-12-12: "we must track guarantees"). */
  private async guaranteeSent(sub: Subscriber, pick: Pick, waitedSince?: number): Promise<void> {
    if (!this.notifyOwners) return;
    const who = sub.username ? `@${esc(sub.username)}` : esc(sub.first_name ?? String(sub.external_id));
    const waited = waitedSince ? ` · waited ${Math.max(0, Math.round((Date.now() - waitedSince) / 60_000))} min` : '';
    await this.notifyOwners(
      [`🔐 <b>Guarantee sent</b>`, `${who} (user ${sub.id}) · STAKE 10${waited}`, `${esc(pick.homeTeam)} - ${esc(pick.awayTeam)} · ${esc(pick.selection)} @${pick.odds}`].join('\n'),
    ).catch(() => undefined);
  }

  /**
   * Delivers a product. If no pick fits right now, the delivery is kept as a durable job and
   * retried until a pick is available, so "it will arrive" is a promise we keep.
   */
  private async deliverProduct(sub: Subscriber, product: Product, offerId?: number): Promise<void> {
    if (await this.tryDeliver(sub, product, offerId)) return;
    await this.publisher.deliver(sub, null, 'text', () =>
      this.sender.sendText(sub, tx(langOf(sub.language), `⏳ No pick meets the <b>${esc(product.name)}</b> rules right now. You will get it as soon as one does.`, `⏳ Ahora mismo ningún pick cumple las reglas de <b>${esc(product.name)}</b>. Lo recibirás en cuanto haya uno.`)),
    );
    this.repo.addJob('deliver', sub.id, { productId: product.id, offerId, since: Date.now() }, new Date(Date.now() + 10 * this.settings.timeUnitMs));
  }

  /**
   * A delivery that was waiting for a pick. It is never dropped and there are no refunds:
   * what the user is owed is a pick, so the job keeps checking until one fits.
   */
  private async runDeliverJob(sub: Subscriber, payload: Record<string, any>): Promise<boolean> {
    const product = getProduct(String(payload.productId));
    if (!product) return true;
    return this.tryDeliver(sub, product, payload.offerId, typeof payload.since === 'number' ? payload.since : undefined);
  }
}
