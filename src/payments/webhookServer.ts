import type { WebhookHandler } from '../webhooks.js';
import { verifyWebhookSignature, type KunfupayWebhookEvent } from './kunfupay.js';
import type { KunfupayPayments } from './index.js';

/** POST /webhooks/kunfupay: signature on the raw body, events deduplicated by eventId. */
export function kunfupayWebhookHandler(secret: string, payments: KunfupayPayments): WebhookHandler {
  return async (raw, headers) => {
    if (!verifyWebhookSignature(raw, headers['x-webhook-signature'] as string | undefined, secret)) {
      return { status: 401, body: { error: 'Invalid signature' } };
    }
    let event: KunfupayWebhookEvent;
    try {
      event = JSON.parse(raw.toString('utf8'));
    } catch {
      return { status: 400, body: { error: 'Invalid JSON' } };
    }
    if (!event.eventId) return { status: 400, body: { error: 'Missing eventId' } };
    await payments.handleWebhook(event, raw.toString('utf8'));
    return { status: 200, body: { received: true } };
  };
}
