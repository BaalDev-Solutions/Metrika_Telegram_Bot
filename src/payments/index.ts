import type { Offer, Subscriber } from '../db/repo.js';

/**
 * Payment module (blueprint: Kunfupay module). The bot asks for a checkout button;
 * when the payment succeeds the provider calls back and Sales unlocks the product.
 */
export interface CheckoutButton {
  text: string;
  /** Real provider: a payment page. */
  url?: string;
  /** Simulation: a bot button that confirms the payment at once. */
  data?: string;
}

export interface PaymentProvider {
  readonly name: string;
  checkoutButton(offer: Offer, sub: Subscriber, label: string): Promise<CheckoutButton>;
}

/** Testing: tapping the button counts as a successful payment. No money moves. */
export class SimulatedPayments implements PaymentProvider {
  readonly name = 'simulated';
  async checkoutButton(offer: Offer, _sub: Subscriber, label: string): Promise<CheckoutButton> {
    return { text: `💳 ${label}`, data: `buy:${offer.id}` };
  }
}

/**
 * Kunfupay: create a payment link per user and offer; its webhook confirms the payment.
 * TODO: wire to the Kunfupay API (products + payment links + webhook signature).
 */
export class KunfupayPayments implements PaymentProvider {
  readonly name = 'kunfupay';
  constructor(
    private readonly apiUrl: string,
    private readonly apiKey: string,
  ) {}
  async checkoutButton(): Promise<CheckoutButton> {
    void this.apiUrl;
    void this.apiKey;
    throw new Error('Kunfupay payments are not wired yet: use PAYMENTS=simulated');
  }
}
