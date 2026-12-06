import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';

/**
 * One HTTP server for all incoming webhooks (Metrika picks feed, Kunfupay payments).
 * Each route gets the exact raw body (needed for signature checks) and the headers.
 * The URL must be public HTTPS (a tunnel such as ngrok locally, or the deployed server).
 */
export type WebhookHandler = (raw: Buffer, headers: IncomingHttpHeaders) => Promise<{ status: number; body: object }>;

export function startWebhookServer(port: number, routes: Record<string, WebhookHandler>): Server {
  const server = createServer((req, res) => {
    // Health check for the host (Render): the process is up and listening.
    if (req.method === 'GET' && (req.url === '/healthz' || req.url === '/')) {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}');
      return;
    }
    const handler = req.method === 'POST' ? routes[req.url ?? ''] : undefined;
    if (!handler) {
      res.writeHead(404).end();
      return;
    }
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', async () => {
      let out: { status: number; body: object };
      try {
        out = await handler(Buffer.concat(chunks), req.headers);
      } catch (e) {
        console.error(`webhook ${req.url} failed`, e);
        out = { status: 503, body: { error: 'Retry delivery' } };
      }
      res.writeHead(out.status, { 'Content-Type': 'application/json' }).end(JSON.stringify(out.body));
    });
  });
  server.listen(port, () => console.log(`Webhooks on :${port} → ${Object.keys(routes).join(', ') || 'health check only'}`));
  return server;
}
