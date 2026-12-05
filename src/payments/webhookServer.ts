import { createServer, type Server } from 'node:http';
import { verifyWebhookSignature, type KunfupayWebhookEvent } from './kunfupay.js';
import type { KunfupayPayments } from './index.js';

/**
 * Receives Kunfupay webhooks at POST /webhooks/kunfupay. The URL must be public
 * (register it in Kunfupay → Webhooks); locally use a tunnel such as ngrok.
 * Signature is checked on the raw body before parsing; events are deduplicated by eventId.
 */
export function startWebhookServer(port: number, secret: string, payments: KunfupayPayments): Server {
  const server = createServer((req, res) => {
    if (req.method !== 'POST' || req.url !== '/webhooks/kunfupay') {
      res.writeHead(404).end();
      return;
    }
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', async () => {
      const raw = Buffer.concat(chunks);
      const json = (status: number, body: object) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
      if (!verifyWebhookSignature(raw, req.headers['x-webhook-signature'] as string | undefined, secret)) {
        return json(401, { error: 'Invalid signature' });
      }
      let event: KunfupayWebhookEvent;
      try {
        event = JSON.parse(raw.toString('utf8'));
      } catch {
        return json(400, { error: 'Invalid JSON' });
      }
      if (!event.eventId) return json(400, { error: 'Missing eventId' });
      try {
        await payments.handleWebhook(event, raw.toString('utf8'));
      } catch (e) {
        console.error('Kunfupay webhook failed', e);
        return json(503, { error: 'Retry delivery' });
      }
      return json(200, { received: true });
    });
  });
  server.listen(port, () => console.log(`Kunfupay webhooks on :${port}/webhooks/kunfupay`));
  return server;
}
