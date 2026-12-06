import type { WebhookHandler } from '../webhooks.js';
import { verifyWebhookSignature, type KunfupayWebhookEvent } from './kunfupay.js';
import type { KunfupayPayments } from './index.js';

/** POST /webhooks/kunfupay: signature on the raw body, events deduplicated by eventId. */
export function kunfupayWebhookHandler(secret: string, payments: KunfupayPayments): WebhookHandler {
  return async (raw, headers) => {
    const signature = headers['x-webhook-signature'] as string | undefined;
    if (!verifyWebhookSignature(raw, signature, secret)) {
      // Setup aid: say whether the event is signed at all, and whether the secret was saved with
      // its variable name stuck in front (a common copy-paste slip).
      const prefix = 'KUNFUPAY_WEBHOOK_SECRET';
      const withoutPrefix = secret.startsWith(prefix) && verifyWebhookSignature(raw, signature, secret.slice(prefix.length).replace(/^[=_:\s]+/, ''));
      console.warn(`Kunfupay webhook rejected: ${!signature ? 'no signature header' : withoutPrefix ? 'the saved secret has its variable name in front: save it again without it' : 'signature does not match the saved secret'}`);
      return { status: 401, body: { error: 'Invalid signature' } };
    }
    console.log('Kunfupay webhook verified');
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
