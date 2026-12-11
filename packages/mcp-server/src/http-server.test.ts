import { readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Client as ModernClient, StreamableHTTPClientTransport as ModernTransport } from '@modelcontextprotocol/client';
import { createJwtStrategy } from '@hypequery/serve';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MCPToolExecutor } from './executor.js';
import {
  createMCPServeAuthenticator,
  createMCPStaticKeyAuthenticator,
  MCPHttpAuthError,
  type MCPHttpAuthenticator,
  type MCPPrincipal,
} from './http-auth.js';
import { listenMCPHttpServer } from './http-node.js';
import { createMCPHttpHandler, type MCPHttpHandler, type MCPHttpHandlerOptions } from './http-server.js';

interface FixtureStep {
  request: { method: string; path: string; headers: Record<string, string>; body?: unknown };
  expect: {
    status: number;
    headers?: Record<string, string>;
    absentHeaders?: string[];
    json?: unknown;
    result?: Record<string, unknown>;
    resultLacks?: string[];
  };
}
interface FixtureCase { id: string; profile: string; description: string; steps: FixtureStep[] }
interface FixtureProfile {
  path: string;
  allowedHosts: string[];
  allowedOrigins: string[];
  auth: { kind: 'static-key'; key: string } | {
    kind: 'jwt'; secret: string; algorithm: string; issuer: string; audience: string; tenantClaim: string;
  };
  oauth?: MCPHttpHandlerOptions['oauth'];
}
const fixture = JSON.parse(readFileSync(
  new URL('../../../specs/mcp/http-transport-v2/cases.json', import.meta.url),
  'utf8',
)) as { version: number; profiles: Record<string, FixtureProfile>; cases: FixtureCase[] };

function fakeExecutor(principal?: MCPPrincipal): MCPToolExecutor {
  return {
    listTools: vi.fn(async () => ({
      tools: [{ name: 'whoami', description: 'Fixture', inputSchema: { type: 'object' as const, properties: {} } }],
    })),
    callTool: vi.fn(async () => ({
      content: [{ type: 'text' as const, text: JSON.stringify({ tenant: principal?.tenantId ?? null }) }],
    })),
    listPrompts: vi.fn(async () => ({ prompts: [] })),
    getPrompt: vi.fn(async () => ({ messages: [] })),
    getManifestHash: vi.fn(() => 'fixture-hash'),
  };
}

function authenticatorFor(profile: FixtureProfile): MCPHttpAuthenticator {
  if (profile.auth.kind === 'static-key') return createMCPStaticKeyAuthenticator({ key: profile.auth.key });
  const { secret, issuer, audience, algorithm, tenantClaim } = profile.auth;
  return createMCPServeAuthenticator({
    strategies: createJwtStrategy({
      secret,
      issuer,
      audience,
      algorithms: [algorithm],
      mapClaims: payload => ({
        userId: typeof payload.sub === 'string' ? payload.sub : undefined,
        tenantId: typeof payload[tenantClaim] === 'string' ? payload[tenantClaim] as string : undefined,
        scopes: typeof payload.scope === 'string' ? payload.scope.split(' ') : undefined,
      }),
    }),
  });
}

const handlers: MCPHttpHandler[] = [];
function handlerFor(options: MCPHttpHandlerOptions): MCPHttpHandler {
  const handler = createMCPHttpHandler(options);
  handlers.push(handler);
  return handler;
}
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(handlers.splice(0).map(handler => handler.close()));
});

async function drain(response: Response): Promise<string> {
  // Read SSE responses only until their first event, which carries the reply.
  if (response.headers.get('content-type')?.startsWith('text/event-stream') && response.body) {
    const reader = response.body.getReader();
    const { value } = await reader.read();
    await reader.cancel();
    return new TextDecoder().decode(value);
  }
  return response.text();
}

/** The JSON-RPC message in a JSON or single-event SSE body. */
function message(text: string): { result?: Record<string, unknown> } {
  const data = text.split('\n').find(line => line.startsWith('data: '));
  return JSON.parse(data ? data.slice('data: '.length) : text);
}

describe('HTTP transport fixture v2', () => {
  it('is the version this server implements', () => {
    expect(fixture.version).toBe(2);
  });

  for (const testCase of fixture.cases) {
    it(`${testCase.id}: ${testCase.description}`, async () => {
      const profile = fixture.profiles[testCase.profile];
      const handler = handlerFor({
        authenticate: authenticatorFor(profile),
        createExecutor: principal => fakeExecutor(principal),
        path: profile.path,
        allowedHosts: profile.allowedHosts,
        allowedOrigins: profile.allowedOrigins,
        oauth: profile.oauth,
      });
      for (const [index, step] of testCase.steps.entries()) {
        const response = await handler.handle(new Request(`http://mcp.example.test${step.request.path}`, {
          method: step.request.method,
          headers: new Headers(step.request.headers),
          body: step.request.body === undefined ? undefined : JSON.stringify(step.request.body),
        }));
        const text = await drain(response);
        expect(response.status, `step ${index}: ${text}`).toBe(step.expect.status);
        for (const [name, value] of Object.entries(step.expect.headers ?? {})) {
          expect(response.headers.get(name), `step ${index} header ${name}`).toBe(value);
        }
        for (const name of step.expect.absentHeaders ?? []) {
          expect(response.headers.get(name), `step ${index} header ${name}`).toBeNull();
        }
        if (step.expect.json !== undefined) expect(JSON.parse(text)).toEqual(step.expect.json);
        if (step.expect.result !== undefined) expect(message(text).result).toMatchObject(step.expect.result);
        for (const key of step.expect.resultLacks ?? []) expect(message(text).result).not.toHaveProperty(key);
      }
    });
  }
});

const KEY = 'test-static-key-0123456789';
function staticHandler(overrides: Partial<MCPHttpHandlerOptions> = {}) {
  const createExecutor = vi.fn((principal: MCPPrincipal) => fakeExecutor(principal));
  const handler = handlerFor({
    authenticate: createMCPStaticKeyAuthenticator({ key: KEY, tenantId: 'acme' }),
    createExecutor,
    allowedHosts: ['mcp.example.test'],
    ...overrides,
  });
  return { handler, createExecutor };
}
const initialize = {
  jsonrpc: '2.0', id: 1, method: 'initialize',
  params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'raw', version: '1' } },
};
function post(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request('http://mcp.example.test/mcp', {
    method: 'POST',
    headers: {
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
      authorization: `Bearer ${KEY}`,
      ...headers,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

const modernMeta = {
  'io.modelcontextprotocol/protocolVersion': '2026-07-28',
  'io.modelcontextprotocol/clientCapabilities': {},
};
function modern(method: string, params: Record<string, unknown> = {}, extraHeaders: Record<string, string> = {}): Request {
  return post({ jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: modernMeta } }, {
    'mcp-protocol-version': '2026-07-28',
    'mcp-method': method,
    ...extraHeaders,
  });
}
function modernClient(handler: MCPHttpHandler, key = KEY) {
  const transport = new ModernTransport(new URL('http://mcp.example.test/mcp'), {
    fetch: (input, init) => handler.handle(new Request(input, init)),
    requestInit: { headers: { authorization: `Bearer ${key}` } },
  });
  const mcp = new ModernClient({ name: 'test', version: '1.0.0' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } });
  return { client: mcp, transport };
}

describe('createMCPHttpHandler', () => {
  it('serves a 2025-era SDK client without a session, building an executor per request', async () => {
    const { handler, createExecutor } = staticHandler();
    const seen: (string | null)[] = [];
    const transport = new StreamableHTTPClientTransport(new URL('http://mcp.example.test/mcp'), {
      fetch: async (input, init) => {
        const response = await handler.handle(new Request(input, init));
        seen.push(response.headers.get('mcp-session-id'));
        return response;
      },
      requestInit: { headers: { authorization: `Bearer ${KEY}` } },
    });
    const mcp = new Client({ name: 'test', version: '1.0.0' });
    await mcp.connect(transport);
    // initialize never reaches the backend.
    expect(createExecutor).not.toHaveBeenCalled();
    await expect(mcp.listTools()).resolves.toMatchObject({ tools: [{ name: 'whoami' }] });
    const result = await mcp.callTool({ name: 'whoami', arguments: {} });
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify({ tenant: 'acme' }) }]);
    expect(createExecutor).toHaveBeenCalledTimes(2);
    expect(createExecutor.mock.calls[0][0]).toMatchObject({ subject: 'static-key', tenantId: 'acme' });
    expect(seen.every(id => id === null)).toBe(true);
    expect(handler.sessionCount).toBe(0);
    await mcp.close();
  });

  it('serves a 2026-07-28 SDK client, with list results private and fresh for catalogTtlMs', async () => {
    const { handler, createExecutor } = staticHandler({ catalogTtlMs: 30_000 });
    const { client: mcp, transport } = modernClient(handler);
    await mcp.connect(transport);
    expect(mcp.getNegotiatedProtocolVersion()).toBe('2026-07-28');
    expect(createExecutor).not.toHaveBeenCalled();
    await expect(mcp.listTools()).resolves.toMatchObject({ tools: [{ name: 'whoami' }] });
    const result = await mcp.callTool({ name: 'whoami', arguments: {} });
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify({ tenant: 'acme' }) }]);
    expect(createExecutor).toHaveBeenCalledTimes(2);
    await mcp.close();

    const raw = message(await drain(await handler.handle(modern('tools/list'))));
    expect(raw.result).toMatchObject({ resultType: 'complete', ttlMs: 30_000, cacheScope: 'private' });
    const prompts = message(await drain(await handler.handle(modern('prompts/list'))));
    expect(prompts.result).toMatchObject({ ttlMs: 30_000, cacheScope: 'private' });
  });

  it('answers any request on any handler: nothing is shared between instances', async () => {
    const first = staticHandler();
    const second = staticHandler();
    const transport = new StreamableHTTPClientTransport(new URL('http://mcp.example.test/mcp'), {
      // Alternate between two "processes", as a round-robin load balancer would.
      fetch: (() => {
        let turn = 0;
        return (input: string | URL | Request, init?: RequestInit) => [first, second][turn++ % 2].handler.handle(new Request(input, init));
      })(),
      requestInit: { headers: { authorization: `Bearer ${KEY}` } },
    });
    const mcp = new Client({ name: 'test', version: '1.0.0' });
    await mcp.connect(transport);
    for (let index = 0; index < 4; index += 1) {
      await expect(mcp.listTools()).resolves.toMatchObject({ tools: [{ name: 'whoami' }] });
    }
    expect(first.createExecutor.mock.calls.length + second.createExecutor.mock.calls.length).toBe(4);
    expect(first.createExecutor).toHaveBeenCalled();
    expect(second.createExecutor).toHaveBeenCalled();
    await mcp.close();
  });

  it('serves over a real Node socket', async () => {
    const { handler } = staticHandler({ allowedHosts: ['127.0.0.1'] });
    const listener = await listenMCPHttpServer(handler, { port: 0 });
    try {
      const transport = new StreamableHTTPClientTransport(new URL(`${listener.url}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${KEY}` } },
      });
      const mcp = new Client({ name: 'test', version: '1.0.0' });
      await mcp.connect(transport);
      await expect(mcp.listTools()).resolves.toMatchObject({ tools: [{ name: 'whoami' }] });
      await mcp.close();
      const modernTransport = new ModernTransport(new URL(`${listener.url}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${KEY}` } },
      });
      const next = new ModernClient({ name: 'test', version: '1.0.0' }, { versionNegotiation: { mode: 'auto' } });
      await next.connect(modernTransport);
      expect(next.getNegotiatedProtocolVersion()).toBe('2026-07-28');
      await expect(next.listTools()).resolves.toMatchObject({ tools: [{ name: 'whoami' }] });
      await next.close();
      // fetch replaces Host, so send the forged one with node:http.
      const status = await new Promise<number | undefined>((resolve, reject) => {
        const forged = httpRequest(`${listener.url}/mcp`, { method: 'POST', headers: { host: 'evil.example.test' } }, (res) => {
          res.resume();
          resolve(res.statusCode);
        });
        forged.on('error', reject);
        forged.end();
      });
      expect(status).toBe(421);
    } finally {
      await listener.close();
    }
  });

  it('builds no executor for initialize, server/discover or notifications', async () => {
    const { handler, createExecutor } = staticHandler();
    expect((await handler.handle(post(initialize))).status).toBe(200);
    expect((await handler.handle(modern('server/discover'))).status).toBe(200);
    expect((await handler.handle(post({ jsonrpc: '2.0', method: 'notifications/initialized' }, { 'mcp-protocol-version': '2025-06-18' }))).status).toBe(202);
    expect(createExecutor).not.toHaveBeenCalled();
  });

  it('answers 503 without details when the executor cannot be created', async () => {
    const { handler } = staticHandler({
      createExecutor: () => {
        throw new Error('backend https://secret.example.test refused PRIVATE_TOKEN');
      },
    });
    expect((await handler.handle(post(initialize))).status).toBe(200);
    for (const request of [post({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, { 'mcp-protocol-version': '2025-06-18' }), modern('tools/list')]) {
      const response = await handler.handle(request);
      expect(response.status).toBe(503);
      expect(await response.text()).not.toMatch(/secret|PRIVATE/);
    }
  });

  it('caps concurrent requests and frees the slot once a response ends', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const createExecutor = vi.fn(async (principal: MCPPrincipal) => {
      await gate;
      return fakeExecutor(principal);
    });
    const { handler } = staticHandler({ maxConcurrentRequests: 1, createExecutor });
    const pending = handler.handle(modern('tools/list'));
    await vi.waitFor(() => expect(createExecutor).toHaveBeenCalledTimes(1));
    const refused = await handler.handle(modern('tools/list'));
    expect(refused.status).toBe(503);
    expect(refused.headers.get('retry-after')).toBe('1');
    release();
    await drain(await pending);
    expect((await handler.handle(modern('tools/list'))).status).toBe(200);
  });

  it('refuses oversized and malformed bodies before parsing them as MCP', async () => {
    const { handler, createExecutor } = staticHandler({ maxRequestBodyBytes: 64 });
    expect((await handler.handle(post(initialize))).status).toBe(413);
    const { handler: other } = staticHandler();
    expect((await other.handle(post('{not json'))).status).toBe(400);
    expect(createExecutor).not.toHaveBeenCalled();
  });

  it('hides unexpected authenticator errors', async () => {
    const { handler } = staticHandler({
      authenticate: () => {
        throw new Error('database password is hunter2');
      },
    });
    const response = await handler.handle(post(initialize));
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain('hunter2');
  });

  it('lets an authenticator refuse with insufficient_scope without OAuth configured', async () => {
    const { handler } = staticHandler({
      authenticate: () => {
        throw new MCPHttpAuthError('insufficient_scope', 'no', { scopes: ['analytics:read'] });
      },
    });
    const response = await handler.handle(post(initialize));
    expect(response.status).toBe(403);
    expect(response.headers.get('www-authenticate')).toBe('Bearer error="insufficient_scope", scope="analytics:read"');
  });

  it('refuses a malformed principal', async () => {
    const { handler } = staticHandler({ authenticate: () => ({ subject: '' }) });
    expect((await handler.handle(post(initialize))).status).toBe(500);
  });

  it('serves nothing when close() runs while the executor is still being created', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const createExecutor = vi.fn(async (principal: MCPPrincipal) => {
      await gate;
      return fakeExecutor(principal);
    });
    const { handler } = staticHandler({ createExecutor });
    const pending = handler.handle(modern('tools/list'));
    await vi.waitFor(() => expect(createExecutor).toHaveBeenCalledTimes(1));

    await handler.close();
    release();
    const response = await pending;

    // The backend answered after shutdown: the caller is told.
    expect(response.status).toBe(503);
  });

  it('answers a browser preflight without a credential and lets extra request headers through', async () => {
    const { handler } = staticHandler({
      allowedOrigins: ['https://app.example.test'],
      allowedRequestHeaders: ['X-Api-Key'],
    });
    const preflight = await handler.handle(new Request('http://mcp.example.test/mcp', {
      method: 'OPTIONS',
      headers: { origin: 'https://app.example.test', 'access-control-request-method': 'POST' },
    }));
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-headers')).toContain('mcp-method');
    expect(preflight.headers.get('access-control-allow-headers')).toContain('x-api-key');
    expect(preflight.headers.get('access-control-allow-credentials')).toBeNull();
  });

  it('stops serving once closed', async () => {
    const { handler } = staticHandler();
    await drain(await handler.handle(post(initialize)));
    await handler.close();
    expect((await handler.handle(post(initialize))).status).toBe(503);
  });

  it('still accepts the deprecated session options, and validates them', () => {
    const base = { authenticate: () => null, createExecutor: () => fakeExecutor() };
    const handler = handlerFor({ ...base, maxSessions: 5, sessionIdleTimeoutMs: 1000 });
    expect(handler.sessionCount).toBe(0);
    expect(() => createMCPHttpHandler({ ...base, maxSessions: 0 })).toThrow(/maxSessions must be a positive integer/);
    expect(() => createMCPHttpHandler({ ...base, sessionIdleTimeoutMs: -1 })).toThrow(/sessionIdleTimeoutMs must be a positive integer/);
  });

  it('validates its configuration', () => {
    const base = { authenticate: () => null, createExecutor: () => fakeExecutor() };
    expect(() => createMCPHttpHandler({ ...base, path: 'mcp' })).toThrow(/absolute path/);
    expect(() => createMCPHttpHandler({ ...base, maxConcurrentRequests: 0 })).toThrow(/positive integer/);
    expect(() => createMCPHttpHandler({ ...base, catalogTtlMs: -1 })).toThrow(/non-negative integer/);
    expect(() => createMCPHttpHandler({ ...base, allowedOrigins: ['https://app.example.test/path'] })).toThrow(/bare origins/);
    expect(() => createMCPHttpHandler({ ...base, allowedHosts: [] })).toThrow(/at least one/);
    expect(() => createMCPHttpHandler({
      ...base,
      oauth: { resource: 'http://mcp.example.test/mcp', authorizationServers: ['https://auth.example.test'] },
    })).toThrow(/https/);
    expect(() => createMCPHttpHandler({
      ...base,
      oauth: { resource: 'https://mcp.example.test/mcp', authorizationServers: [] },
    })).toThrow(/at least one/);
    expect(() => createMCPHttpHandler({ createExecutor: base.createExecutor } as unknown as MCPHttpHandlerOptions))
      .toThrow(/authenticate is required/);
  });
});
