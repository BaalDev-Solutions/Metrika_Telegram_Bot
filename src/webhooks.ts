import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';

/**
 * One HTTP server for all incoming webhooks (Metrika picks feed, Kunfupay payments).
 * Each route gets the exact raw body (needed for signature checks) and the headers.
 * The URL must be public HTTPS (a tunnel such as ngrok locally, or the deployed server).
 */
export type WebhookHandler = (raw: Buffer, headers: IncomingHttpHeaders) => Promise<{ status: number; body: object }>;

/** A read-only GET route (exports). It gets the parsed URL (for its query) and the headers. */
export type ReadResult = { status: number; body: object; /** Set to send the visitor on to another address (a 302) instead of a JSON body. */ redirect?: string };
export type ReadHandler = (url: URL, headers: IncomingHttpHeaders) => ReadResult | Promise<ReadResult>;

export function startWebhookServer(port: number, routes: Record<string, WebhookHandler>, reads: Record<string, ReadHandler> = {}): Server {
  const server = createServer((req, res) => {
    // Health check for the host (Render): the process is up and listening.
    if (req.method === 'GET' && (req.url === '/healthz' || req.url === '/')) {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}');
      return;
    }
    if (req.method === 'GET') {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const read = reads[url.pathname];
      if (read) {
        void Promise.resolve()
          .then(() => read(url, req.headers))
          .catch((e): ReadResult => {
            console.error(`export ${url.pathname} failed`, e);
            return { status: 500, body: { error: 'Export failed' } };
          })
          .then((out) =>
            out.redirect
              ? res.writeHead(302, { Location: out.redirect, 'Cache-Control': 'no-store' }).end()
              : res.writeHead(out.status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(out.body)),
          );
        return;
      }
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
  server.listen(port, () => console.log(`Webhooks on :${port} → ${[...Object.keys(routes), ...Object.keys(reads)].join(', ') || 'health check only'}`));
  return server;
}
