/**
 * `orion fetch` must time out even when the server sends headers and then
 * stalls, and must stop downloading once it has the 50 KB it keeps instead of
 * reading the whole body first.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as http from 'http';
import type { AddressInfo } from 'net';
import { fetchUrl } from '../commands/fetch.js';

const LIMIT = 50 * 1024;
const BODY_CAP = 64 * 1024 * 1024;

let server: http.Server;
let base: string;
let sentBytes: number;
let clientClosed: Promise<void>;

beforeEach(async () => {
  sentBytes = 0;
  let markClosed: () => void = () => {};
  clientClosed = new Promise(resolve => { markClosed = resolve; });

  server = http.createServer((req, res) => {
    res.on('close', () => markClosed());
    if (req.url === '/stall') {
      // Headers and a first chunk, then nothing.
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.write('partial');
      return;
    }
    if (req.url === '/endless') {
      // A body far larger than the limit (capped so a client that reads it
      // all cannot exhaust memory): only the client giving up ends it early.
      res.writeHead(200, { 'content-type': 'text/plain' });
      const chunk = Buffer.alloc(16 * 1024, 'a');
      const pump = () => {
        while (!res.destroyed) {
          if (sentBytes >= BODY_CAP) {
            res.end();
            return;
          }
          sentBytes += chunk.length;
          if (!res.write(chunk)) {
            res.once('drain', pump);
            return;
          }
        }
      };
      pump();
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
});

describe('fetchUrl', () => {
  it('times out when the body stalls after the headers arrive', async () => {
    const started = Date.now();
    const result = await fetchUrl(`${base}/stall`, false, 300);

    expect(result.error).toMatch(/timed out/);
    expect(result.content).toBeNull();
    expect(Date.now() - started).toBeLessThan(3000);
  }, 5000);

  it('stops reading an endless body at the size limit', async () => {
    const result = await fetchUrl(`${base}/endless`, false, 3000);

    expect(result.error).toBeNull();
    expect(result.content).toHaveLength(LIMIT);
    await clientClosed; // the download was cancelled, not left running
    expect(sentBytes).toBeLessThan(BODY_CAP);
  }, 5000);
});
