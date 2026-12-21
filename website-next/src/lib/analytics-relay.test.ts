import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  ANALYTICS_RELAY_PREFIX,
  POSTHOG_RELAY_PATH,
  UMAMI_RELAY_PATH,
  UMAMI_SCRIPT_URL,
  analyticsRelayDestination,
  analyticsRelayRequestHeaders,
  isAnalyticsRelayPath,
} from './analytics-relay';

const destination = (pathname: string, search = '') => analyticsRelayDestination(pathname, search)?.toString() ?? null;

test('the Umami script and its send endpoint both go through the relay', () => {
  // The script posts to `${data-host-url}/api/send`, so both paths must be relayed.
  assert.equal(destination(UMAMI_SCRIPT_URL), 'https://cloud.umami.is/script.js');
  assert.equal(destination(`${UMAMI_RELAY_PATH}/api/send`), 'https://gateway.umami.is/api/send');
});

test('PostHog assets go to the assets host and events to the API host, query kept', () => {
  assert.equal(destination(`${POSTHOG_RELAY_PATH}/static/array.js`), 'https://us-assets.i.posthog.com/static/array.js');
  assert.equal(
    destination(`${POSTHOG_RELAY_PATH}/array/phc_x/config.js`),
    'https://us-assets.i.posthog.com/array/phc_x/config.js',
  );
  assert.equal(destination(`${POSTHOG_RELAY_PATH}/e`, '?ip=0&_=1'), 'https://us.i.posthog.com/e?ip=0&_=1');
  assert.equal(destination(`${POSTHOG_RELAY_PATH}/flags`, '?v=2'), 'https://us.i.posthog.com/flags?v=2');
});

test('paths the relay does not serve are not proxied anywhere', () => {
  assert.equal(destination(`${UMAMI_RELAY_PATH}/anything-else`), null);
  assert.equal(destination(`${UMAMI_RELAY_PATH}/script.js/extra`), null);
  assert.equal(destination(ANALYTICS_RELAY_PREFIX), null);
  assert.equal(destination(`${ANALYTICS_RELAY_PREFIX}/x/e`), null);
});

test('isAnalyticsRelayPath matches only the relay prefix', () => {
  assert.ok(isAnalyticsRelayPath(UMAMI_SCRIPT_URL));
  assert.ok(isAnalyticsRelayPath(`${POSTHOG_RELAY_PATH}/e`));
  assert.ok(!isAnalyticsRelayPath('/_hqx/u/script.js'));
  assert.ok(!isAnalyticsRelayPath('/blog'));
});

test('cookies and auth headers are never forwarded to a vendor', () => {
  const incoming = new Headers({
    cookie: 'hq-cms-session=secret; cc_cookie=1',
    authorization: 'Bearer secret',
    'proxy-authorization': 'Basic secret',
    'user-agent': 'Mozilla/5.0',
    'content-type': 'application/json',
    'x-forwarded-for': '203.0.113.7',
  });
  const forwarded = analyticsRelayRequestHeaders(incoming);
  assert.equal(forwarded.get('cookie'), null);
  assert.equal(forwarded.get('authorization'), null);
  assert.equal(forwarded.get('proxy-authorization'), null);
  // The vendors still need these to count and place the visit.
  assert.equal(forwarded.get('user-agent'), 'Mozilla/5.0');
  assert.equal(forwarded.get('content-type'), 'application/json');
  assert.equal(forwarded.get('x-forwarded-for'), '203.0.113.7');
  // The caller's headers are left untouched.
  assert.equal(incoming.get('cookie'), 'hq-cms-session=secret; cc_cookie=1');
});

test('the relay prefix avoids words that ad-block filter lists match on', () => {
  assert.doesNotMatch(ANALYTICS_RELAY_PREFIX, /analytics|stats|umami|posthog|ingest|track/i);
});

test('the proxy matcher sends relay requests through proxy.ts and still skips Next internals', () => {
  // Read the literal Next reads at build time, not a copy of it.
  const proxySource = readFileSync(new URL('../proxy.ts', import.meta.url), 'utf8');
  const literal = proxySource.match(/matcher:\s*\['((?:[^'\\]|\\.)*)'\]/)?.[1];
  assert.ok(literal, 'could not find the matcher literal in src/proxy.ts');
  const matcher = new RegExp(`^${literal.replace(/\\\\/g, '\\')}$`);

  for (const path of [UMAMI_SCRIPT_URL, `${UMAMI_RELAY_PATH}/api/send`, `${POSTHOG_RELAY_PATH}/e`, '/blog', '/docs/quick-start']) {
    assert.match(path, matcher, `${path} must reach proxy.ts`);
  }
  for (const path of ['/_next/static/chunk.js', '/api/telemetry', '/llms.mdx/docs/x']) {
    assert.doesNotMatch(path, matcher, `${path} must skip proxy.ts`);
  }
});
