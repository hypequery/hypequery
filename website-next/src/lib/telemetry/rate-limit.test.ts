import assert from 'node:assert/strict';
import { test } from 'node:test';
import { platformRateLimit } from './rate-limit';

// The OpenNext worker entrypoint publishes the Cloudflare context (with the
// Worker's bindings in `env`) on this global; getCloudflareContext reads it.
const cloudflareContext = Symbol.for('__cloudflare-context__');
type Global = Record<symbol, unknown>;

type LimitCall = { key: string };

function limiter(result: boolean | Error) {
  const calls: LimitCall[] = [];
  return {
    calls,
    binding: {
      async limit(options: LimitCall) {
        calls.push(options);
        if (result instanceof Error) throw result;
        return { success: result };
      },
    },
  };
}

function request(headers: Record<string, string> = {}) {
  return new Request('https://hypequery.com/api/telemetry', { method: 'POST', headers });
}

async function onWorker<T>(env: Record<string, unknown>, run: () => Promise<T>): Promise<T> {
  const original = { fetch: globalThis.fetch, error: console.error };
  globalThis.fetch = async () => assert.fail('the Vercel Firewall must not be called on Cloudflare');
  (globalThis as unknown as Global)[cloudflareContext] = { env, cf: undefined, ctx: undefined };
  try {
    return await run();
  } finally {
    delete (globalThis as unknown as Global)[cloudflareContext];
    globalThis.fetch = original.fetch;
    console.error = original.error;
  }
}

test('on Cloudflare, counts requests per client IP with the TELEMETRY_RATE_LIMITER binding', async () => {
  const allowed = limiter(true);
  await onWorker({ TELEMETRY_RATE_LIMITER: allowed.binding }, async () => {
    assert.equal(await platformRateLimit(request({ 'cf-connecting-ip': '203.0.113.7', 'x-forwarded-for': '198.51.100.1' })), 'allowed');
    assert.equal(await platformRateLimit(request()), 'allowed');
  });
  assert.deepEqual(allowed.calls, [{ key: '203.0.113.7' }, { key: 'unknown' }]);

  const limited = limiter(false);
  await onWorker({ TELEMETRY_RATE_LIMITER: limited.binding }, async () => {
    assert.equal(await platformRateLimit(request({ 'cf-connecting-ip': '203.0.113.7' })), 'limited');
  });
  assert.equal(limited.calls.length, 1);
});

test('on Cloudflare, a missing binding fails closed and a limiter error fails open', async () => {
  await onWorker({}, async () => {
    assert.equal(await platformRateLimit(request({ 'cf-connecting-ip': '203.0.113.7' })), 'unconfigured');
  });

  const failing = limiter(new Error('binding unavailable'));
  const errors: unknown[][] = [];
  await onWorker({ TELEMETRY_RATE_LIMITER: failing.binding }, async () => {
    console.error = (...args) => { errors.push(args); };
    assert.equal(await platformRateLimit(request({ 'cf-connecting-ip': '203.0.113.7' })), 'allowed');
  });
  assert.equal(failing.calls.length, 1);
  assert.deepEqual(errors, [['CLI telemetry rate limit check failed']]);
});

test('off Cloudflare, falls back to the Vercel Firewall', async () => {
  const original = { fetch: globalThis.fetch, nodeEnv: process.env.NODE_ENV, warn: console.warn };
  const urls: string[] = [];
  assert.equal((globalThis as unknown as Global)[cloudflareContext], undefined);
  globalThis.fetch = async input => {
    urls.push(String(input));
    return new Response(null, { status: 429 });
  };
  Object.assign(process.env, { NODE_ENV: 'production' });
  console.warn = () => {};
  try {
    const firewallRequest = request({ host: 'hypequery.com', 'x-real-ip': '203.0.113.7' });
    assert.equal(await platformRateLimit(firewallRequest), 'limited');
    assert.equal(urls.length, 1);
    assert.match(urls[0], /\/\.well-known\/vercel\/rate-limit-api\//);
  } finally {
    globalThis.fetch = original.fetch;
    Object.assign(process.env, { NODE_ENV: original.nodeEnv });
    if (original.nodeEnv === undefined) delete (process.env as Record<string, string | undefined>).NODE_ENV;
    console.warn = original.warn;
  }
});
