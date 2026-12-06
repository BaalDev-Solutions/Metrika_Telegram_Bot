import type { Repo } from '../db/repo.js';
import type { Publisher } from '../core/publisher.js';
import type { WebhookHandler } from '../webhooks.js';
import { scoreText, verifyMetrikaWebhookSignature, type MetrikaWebhookEvent } from './metrikaEngine.js';

/**
 * POST /webhooks/metrika: METRIKA picks feed events.
 *   batch.published → publish the latest batch     pick.resolved → reply with the result
 *   webhook.test    → 200, no-op
 * Signature: HMAC-SHA256 of `${timestamp}.${rawBody}`, timestamp within 300 s.
 * Events are stored once by id (retries never double-post); work runs after the 2xx,
 * because Metrika expects an answer within 5 s.
 */
export function metrikaWebhookHandler(secret: string, repo: Repo, publisher: Publisher): WebhookHandler {
  return async (raw, headers) => {
    const rawBody = raw.toString('utf8');
    const ok = verifyMetrikaWebhookSignature({
      rawBody,
      timestampHeader: headers['x-metrika-timestamp'] as string | undefined,
      signatureHeader: headers['x-metrika-signature'] as string | undefined,
      secret,
    });
    if (!ok) return { status: 401, body: { error: 'Invalid signature' } };
    let event: MetrikaWebhookEvent;
    try {
      event = JSON.parse(rawBody);
    } catch {
      return { status: 400, body: { error: 'Invalid JSON' } };
    }
    if (!event.id) return { status: 400, body: { error: 'Missing id' } };
    if (event.event === 'webhook.test') return { status: 200, body: { received: true, test: true } };
    if (!repo.recordWebhookEvent(event.id, 'metrika', event.event, rawBody)) {
      return { status: 200, body: { received: true, duplicate: true } };
    }
    setImmediate(() => void handleMetrikaEvent(event, publisher).catch((e) => console.error('Metrika event failed', e)));
    return { status: 200, body: { received: true } };
  };
}

export async function handleMetrikaEvent(event: MetrikaWebhookEvent, publisher: Publisher): Promise<void> {
  if (event.event === 'batch.published') {
    await publisher.publishLatest();
  } else if (event.event === 'pick.resolved') {
    const { pickId, status, score } = event.data;
    if (pickId && (status === 'won' || status === 'lost' || status === 'void')) {
      await publisher.resolve({ pickId, status, score: scoreText(score) });
    }
  }
}
