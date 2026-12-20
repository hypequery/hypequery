import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  ANALYTICS_RELAY_PREFIX,
  POSTHOG_RELAY_PATH,
  UMAMI_RELAY_PATH,
  UMAMI_SCRIPT_URL,
  analyticsRelayRewrites,
} from './analytics-relay';

const rewrites = analyticsRelayRewrites();
const destinationFor = (source: string) => rewrites.find((r) => r.source === source)?.destination;

test('every relay rewrite stays under the relay prefix and points at https', () => {
  for (const { source, destination } of rewrites) {
    assert.ok(source.startsWith(`${ANALYTICS_RELAY_PREFIX}/`), source);
    assert.ok(destination.startsWith('https://'), destination);
  }
});

test('the Umami script and its send endpoint both go through the relay', () => {
  // The script posts to `${data-host-url}/api/send`, so both paths must be rewritten.
  assert.equal(destinationFor(UMAMI_SCRIPT_URL), 'https://cloud.umami.is/script.js');
  assert.equal(destinationFor(`${UMAMI_RELAY_PATH}/api/send`), 'https://gateway.umami.is/api/send');
});

test('PostHog assets match before the catch-all API rewrite', () => {
  const index = (source: string) => rewrites.findIndex((r) => r.source === source);
  const catchAll = index(`${POSTHOG_RELAY_PATH}/:path*`);
  assert.ok(catchAll > index(`${POSTHOG_RELAY_PATH}/static/:path*`));
  assert.ok(catchAll > index(`${POSTHOG_RELAY_PATH}/array/:path*`));
});

test('the relay prefix avoids words that ad-block filter lists match on', () => {
  assert.doesNotMatch(ANALYTICS_RELAY_PREFIX, /analytics|stats|umami|posthog|ingest|track/i);
});

test('src/proxy.ts leaves relay requests alone', () => {
  const proxySource = readFileSync(new URL('../proxy.ts', import.meta.url), 'utf8');
  assert.match(proxySource, /_hq\//, 'the proxy matcher must exclude the relay prefix');
});
