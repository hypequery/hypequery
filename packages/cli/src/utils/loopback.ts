import { request } from 'node:http';
import { Readable } from 'node:stream';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** A name under `.localhost`, which RFC 6761 reserves for this machine. */
function isLocalhostName(hostname: string): boolean {
  return hostname.endsWith('.localhost');
}

/** Whether a URL's hostname names this machine, so plain HTTP to it stays here. */
export function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname) || isLocalhostName(hostname);
}

/**
 * `fetch` that also reaches `*.localhost`. A self-hosted hypequery serves each
 * project at such a name when it runs on this machine. Browsers send those to
 * loopback themselves; the system resolver on macOS and some Linux
 * distributions doesn't know them, so Node's `fetch` can't connect.
 */
export const loopbackFetch: typeof fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.protocol !== 'http:' || !isLocalhostName(url.hostname)) return fetch(input, init);
  const outgoing = new Request(input, init);
  const body = Buffer.from(await outgoing.arrayBuffer());
  return new Promise((resolve, reject) => {
    const sent = request(
      {
        host: 'localhost',
        port: url.port || 80,
        path: `${url.pathname}${url.search}`,
        method: outgoing.method,
        headers: { ...Object.fromEntries(outgoing.headers), host: url.host, 'content-length': body.length },
        signal: init?.signal ?? undefined,
      },
      (incoming) => {
        const status = incoming.statusCode ?? 502;
        // Never followed: the caller's API key must not go anywhere else.
        if (status >= 300 && status < 400) {
          incoming.destroy();
          reject(new TypeError('The endpoint redirected.'));
          return;
        }
        const headers = new Headers();
        for (const [name, value] of Object.entries(incoming.headers)) {
          for (const item of [value ?? []].flat()) headers.append(name, item);
        }
        const empty = status === 204 || status === 205;
        if (empty) incoming.resume();
        resolve(new Response(empty ? null : (Readable.toWeb(incoming) as ReadableStream), { status, headers }));
      },
    );
    sent.on('error', (error) => reject(init?.signal?.aborted ? init.signal.reason : error));
    sent.end(body);
  });
};
