import http from 'node:http';
import { sleep } from './wait.js';

/**
 * Starts a local fake webhook receiver on an ephemeral port.
 *
 * @param {object} [options]
 * @param {(request: object, count: number) => { status?: number, delayMs?: number }} [options.respond]
 *   Decides how to answer each request (`count` is 1-based).
 * @returns {Promise<{ url: string, requests: Array<{ method: string, url: string, headers: object, body: string }>, close: () => Promise<void> }>}
 */
export async function startReceiver({ respond = () => ({ status: 200 }) } = {}) {
  const requests = [];

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', async () => {
      const record = {
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      };
      requests.push(record);
      const { status = 200, delayMs = 0 } = respond(record, requests.length);
      if (delayMs > 0) await sleep(delayMs);
      res.writeHead(status);
      res.end('ok');
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  return {
    url: `http://127.0.0.1:${port}/hook`,
    requests,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
