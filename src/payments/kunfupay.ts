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
  idempotencyKey: string;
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
  eventType: string; // payment.completed | payment.failed | ...
  payload: {
    checkoutSessionId?: string;
    externalReference?: string;
    amount?: number;
    currency?: string;
    status?: string;
    metadata?: Record<string, string>;
  };
  timestamp: number;
}
