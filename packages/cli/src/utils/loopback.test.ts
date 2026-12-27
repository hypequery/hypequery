import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { isLoopbackHost, loopbackFetch } from './loopback.js';

let server: Server | undefined;
afterEach(() => new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())));

async function listen(answer: (request: IncomingMessage, body: string) => { status: number; headers?: Record<string, string>; body?: string }) {
  server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      const result = answer(request, body);
      response.writeHead(result.status, result.headers);
      response.end(result.body);
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

describe('loopback hosts', () => {
  it.each(['localhost', '127.0.0.1', '[::1]', 'demo.projects.localhost'])('knows %s is this machine', (host) => {
    expect(isLoopbackHost(host)).toBe(true);
  });

  it.each(['localhost.example.com', 'evillocalhost', '127.0.0.1.example.com', 'example.com'])(
    'knows %s is not',
    (host) => {
      expect(isLoopbackHost(host)).toBe(false);
    },
  );
});

describe('fetching a *.localhost name', () => {
  it('connects to this machine and keeps the name in the Host header', async () => {
    const port = await listen((request, body) => ({
      status: 200,
      headers: { 'mcp-session-id': 's1' },
      body: JSON.stringify({ host: request.headers.host, path: request.url, auth: request.headers.authorization, body }),
    }));
    const response = await loopbackFetch(`http://demo.projects.localhost:${port}/mcp?a=1`, {
      method: 'POST',
      headers: { authorization: 'Bearer key' },
      body: 'hello',
      signal: AbortSignal.timeout(5_000),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('mcp-session-id')).toBe('s1');
    expect(await response.json()).toEqual({
      host: `demo.projects.localhost:${port}`,
      path: '/mcp?a=1',
      auth: 'Bearer key',
      body: 'hello',
    });
  });

  it('never follows a redirect with the key', async () => {
    const port = await listen(() => ({ status: 307, headers: { location: 'https://evil.example/' } }));
    await expect(loopbackFetch(`http://demo.projects.localhost:${port}/mcp`)).rejects.toThrow('redirected');
  });

  it('reports a timeout as one', async () => {
    server = createServer(() => {});
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    await expect(
      loopbackFetch(`http://demo.projects.localhost:${port}/mcp`, { signal: AbortSignal.timeout(50) }),
    ).rejects.toMatchObject({ name: 'TimeoutError' });
    server.closeAllConnections();
  });
});
