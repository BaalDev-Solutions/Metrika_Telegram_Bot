import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Kunfupay "simple payment link" API client.
 * Docs: admin.kunfupay.com → API Kunfupay → Documentación API → Link de pago simple.
 *
 *   POST /api/v1/external/checkout/sessions      → { id, checkoutUrl, status: 'pending', ... }
 *   GET  /api/v1/external/checkout/sessions/:id  → { id, status: 'pending' | 'completed' | ... }
 *   Webhook payment.completed (X-Webhook-Signature: sha256=<hex HMAC of raw body>)
 *
 * Amounts are in major units (14.99 = €14.99). Rate limit: 60 req/min per endpoint.
 *
 * Recurring Premium uses the "Productos por suscripción" API (same key and webhook):
 *   POST /api/v1/external/subscriptions/products     create the product + weekly/monthly plans (once, setup script)
 *   POST /api/v1/external/subscriptions/create       a subscription checkout for one member and plan
 *   GET  /api/v1/external/subscriptions/:id          status + currentPeriodStart/End (id = session id)
 *   GET  /api/v1/external/subscriptions/:id/payments payment history
 *   POST /api/v1/external/subscriptions/:id/cancel   stops renewals at once (no refund)
 *   Webhooks subscription.activated | payment_succeeded | payment_failed | suspended | canceled,
 *            dispute.subscription.opened, refund.subscription.completed
 */

export interface CheckoutSession {
  id: string;
  checkoutUrl?: string;
  paymentUrl?: string;
  status: string; // pending | completed | failed | ...
  amount: number;
  currency: string;
  externalReference?: string;
  metadata?: Record<string, string>;
  expiresAt?: number;
}

export interface CreateSessionInput {
  amount: number;
  currency: 'EUR' | 'USD';
  description: string;
  externalReference: string;
  metadata: Record<string, string>;
  successUrl?: string;
  /** Which of the account's stores sells it (needed when several stores share the currency). */
  storeId?: string;
  idempotencyKey: string;
}

export interface BillingInterval {
  unit: 'day' | 'week' | 'month' | 'year';
  count: number;
}

export interface SubscriptionSession {
  id: string;
  checkoutUrl?: string;
  status: string; // pending | active | payment_failed | canceled | suspended | ...
  paymentPlanId?: string | null;
  amount?: number | null;
  currency?: string;
  currentPeriodStart?: number;
  currentPeriodEnd?: number;
  customerId?: string;
  metadata?: Record<string, string>;
  expiresAt?: number;
}

export interface SubscriptionPayment {
  id: string;
  amount: number;
  currency: string;
  status: string; // succeeded | failed | ...
  paymentDate?: number;
  createdAt: number;
}

export interface SubscriptionProduct {
  id: string;
  name: string;
  currency: string;
  storeId?: string;
  paymentPlans: Array<{ id: string; name: string; price: number; currency: string; billingInterval: BillingInterval }>;
}

export class KunfupayClient {
  constructor(
    private readonly apiKey: string,
    private readonly baseUrl = 'https://api.kunfupay.com',
  ) {
    if (!apiKey) throw new Error('KUNFUPAY_API_KEY is required when PAYMENTS=kunfupay');
  }

  async createSession(input: CreateSessionInput): Promise<CheckoutSession> {
    const { idempotencyKey, ...body } = input;
    return this.request<CheckoutSession>('POST', '/api/v1/external/checkout/sessions', body, {
      'Idempotency-Key': idempotencyKey,
    });
  }

  async getSession(id: string): Promise<CheckoutSession> {
    return this.request<CheckoutSession>('GET', `/api/v1/external/checkout/sessions/${encodeURIComponent(id)}`);
  }

  // --- Subscription products (recurring) ---------------------------------------------

  /** Creates the subscription product and its plans. `amount` in minor units (1999 = €19.99). Idempotent by key. */
  async createSubscriptionProduct(input: {
    name: string;
    currency: 'EUR' | 'USD' | 'GBP';
    /** The Kunfupay store to sell it from (its currency must match); default store when omitted. */
    storeId?: string;
    plans: Array<{ name: string; amount: number; billingInterval: BillingInterval }>;
    idempotencyKey: string;
  }): Promise<SubscriptionProduct> {
    return this.request<SubscriptionProduct>(
      'POST',
      '/api/v1/external/subscriptions/products',
      { name: input.name, currency: input.currency, ...(input.storeId ? { storeId: input.storeId } : {}), paymentPlans: input.plans },
      { 'Idempotency-Key': input.idempotencyKey },
    );
  }

  async createSubscriptionSession(input: {
    productId: string;
    paymentPlanId: string;
    customerId: string;
    externalReference: string;
    metadata: Record<string, string>;
    successUrl?: string;
    idempotencyKey: string;
  }): Promise<SubscriptionSession> {
    const { idempotencyKey, ...body } = input;
    return this.request<SubscriptionSession>('POST', '/api/v1/external/subscriptions/create', body, { 'Idempotency-Key': idempotencyKey });
  }

  async getSubscription(sessionId: string): Promise<SubscriptionSession> {
    return this.request<SubscriptionSession>('GET', `/api/v1/external/subscriptions/${encodeURIComponent(sessionId)}`);
  }

  async getSubscriptionPayments(sessionId: string): Promise<SubscriptionPayment[]> {
    const res = await this.request<{ payments: SubscriptionPayment[] }>('GET', `/api/v1/external/subscriptions/${encodeURIComponent(sessionId)}/payments`);
    return res.payments ?? [];
  }

  /** Stops the renewals at once. Kunfupay does not wait for the period end and refunds nothing. */
  async cancelSubscription(sessionId: string): Promise<void> {
    await this.request<{ status: string }>('POST', `/api/v1/external/subscriptions/${encodeURIComponent(sessionId)}/cancel`);
  }

  private async request<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
    const res = await fetch(new URL(path, this.baseUrl), {
      method,
      headers: {
        'X-API-Key': this.apiKey,
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) {
      const retry = res.headers.get('Retry-After');
      throw new Error(`Kunfupay ${method} ${path} → ${res.status}${retry ? ` (retry after ${retry}s)` : ''}: ${text.slice(0, 300)}`);
    }
    return JSON.parse(text) as T;
  }
}

/** Verifies X-Webhook-Signature (sha256=<hex>) over the exact raw body. */
export function verifyWebhookSignature(rawBody: Buffer, header: string | undefined, secret: string): boolean {
  if (!secret || typeof header !== 'string' || !/^sha256=[a-f0-9]{64}$/i.test(header)) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  const received = Buffer.from(header.slice(7), 'hex');
  return received.length === expected.length && timingSafeEqual(received, expected);
}

export interface KunfupayWebhookEvent {
  eventId: string;
  eventType: string; // payment.completed | payment.failed | subscription.* | dispute.subscription.* | refund.subscription.*
  payload: {
    checkoutSessionId?: string;
    subscriptionSessionId?: string;
    subscriptionId?: string;
    paymentId?: string;
    currentPeriodStart?: number;
    currentPeriodEnd?: number;
    customerId?: string;
    refund?: { status?: string; refundType?: string };
    dispute?: { id?: string; status?: string };
    externalReference?: string;
    amount?: number;
    currency?: string;
    status?: string;
    metadata?: Record<string, string>;
  };
  timestamp: number;
}
