import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { telemetryConfig } from './config';
import { instanceBatch, instanceStage } from './instance-event';
import { INSTANCE_REPORT_VALUES, isInstanceReport, type InstanceReport } from './instance-report';
import { handleInstanceReport } from './instances';
import type { RateLimiter } from './rate-limit';

// Written by the app, whose own tests pin it to the payload it sends.
const contract = JSON.parse(readFileSync(
  new URL('../../../../cloud/apps/web/src/lib/self-hosted/telemetry-contract.json', import.meta.url), 'utf8',
)) as { values: unknown; example: InstanceReport };

const env = { POSTHOG_PROJECT_TOKEN: 'phc_test', TELEMETRY_PROJECT_HMAC_SECRET: 'a'.repeat(64) };
const allow: RateLimiter = async () => 'allowed';
const report = (changes: Record<string, unknown> = {}) => ({ ...structuredClone(contract.example), ...changes });
const request = (body: unknown, headers: Record<string, string> = {}) => new Request('https://hypequery.com/api/telemetry/instances', {
  method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
});

test('accepts what the app sends, and knows the same values', async () => {
  assert.deepEqual(INSTANCE_REPORT_VALUES, contract.values);
  let scheduled = 0;
  const response = await handleInstanceReport(request(report()), () => { scheduled++; }, env, allow);
  assert.equal(response.status, 202);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(scheduled, 1);
  assert.equal(isInstanceReport(report({ licenseId: 'lic_acme', plan: 'self-hosted:enterprise' })), true);
  assert.equal(isInstanceReport(report({ version: 'dev' })), true);
  assert.equal(isInstanceReport(report({ version: '1.0.0-rc.0' })), true);
});

test('refuses anything undocumented, exact counts and identifying values', async () => {
  const { totals, last7d, settings } = contract.example;
  for (const changes of [
    { hostname: 'analytics.acme.example' }, { schema: 2 }, { instanceId: 'someone@example.com' }, { instanceId: 'id' },
    { sentAt: 'yesterday' }, { version: 'acme-build' }, { version: '1.0.0\n' }, { plan: 'cloud:beta' }, { licenseId: 'Acme Ltd' }, { activated: 'yes' },
    { totals: { ...totals, users: 4 } }, { totals: { ...totals, users: '4' } }, { totals: { ...totals, names: '1' } },
    { totals: { users: '1' } }, { last7d: { ...last7d, tenants: undefined } }, { last12h: null },
    { settings: { ...settings, signIn: ['acme-sso'] } }, { settings: { ...settings, signIn: ['oidc', 'oidc'] } },
    { settings: { ...settings, mail: 'smtp.acme.example' } },
  ]) {
    const response = await handleInstanceReport(request(report(changes)), () => assert.fail('scheduled'), env, allow);
    assert.equal(response.status, 400, JSON.stringify(changes));
  }
  for (const body of [null, [], 'report']) assert.equal(isInstanceReport(body), false);
});

test('shares the CLI endpoint\'s guards', async () => {
  const status = async (input: Request, config: Record<string, string | undefined>, limit: RateLimiter) =>
    (await handleInstanceReport(input, () => assert.fail('scheduled'), config, limit)).status;
  assert.equal(await status(request(report()), {}, allow), 503);
  assert.equal(await status(request(report()), env, async () => 'unconfigured'), 503);
  assert.equal(await status(request(report()), env, async () => 'limited'), 429);
  assert.equal(await status(request(report(), { 'content-type': 'text/plain' }), env, allow), 415);
  assert.equal(await status(request(report(), { 'content-length': '65537' }), env, allow), 413);
});

test('sends PostHog one flat event, dated on arrival, with nothing about the caller', async () => {
  const original = globalThis.fetch;
  const sent: { url: string; body: ReturnType<typeof instanceBatch> }[] = [];
  globalThis.fetch = async (url, init) => {
    assert.deepEqual(init?.headers, { 'Content-Type': 'application/json' });
    sent.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    return new Response(null, { status: 200 });
  };
  try {
    let forward: (() => Promise<void>) | undefined;
    const caller = { 'cf-connecting-ip': '203.0.113.7', 'user-agent': 'acme-agent', cookie: 'session=acme' };
    await handleInstanceReport(request(report({ sentAt: '2001-01-01T00:00:00.000Z' }), caller), callback => { forward = callback; }, env, allow);
    await forward?.();
  } finally {
    globalThis.fetch = original;
  }
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, 'https://us.i.posthog.com/batch/');
  assert.doesNotMatch(JSON.stringify(sent), /203\.0\.113|acme|2001-01-01/);

  const receivedAt = new Date('2026-12-28T12:00:00.000Z');
  assert.deepEqual(instanceBatch(contract.example, telemetryConfig(env)!, receivedAt), {
    token: 'phc_test',
    batch: [{
      event: 'self_hosted_instance_reported',
      timestamp: '2026-12-28T12:00:00.000Z',
      properties: {
        distinct_id: '5f0d7d0e-6f0b-4f43-9f43-3d1c5a1d8f10', schema_version: 1, app_version: '1.4.0', plan: 'oss',
        stage: 'activated', activated: true,
        organizations: '1', users: '2-5', projects: '2-5', connected_projects: '2-5', published_projects: '1',
        gateway_requests_12h: '101-1000', tenant_requests_12h: '101-1000', end_user_requests_12h: '0', mcp_requests_12h: '6-20',
        chat_turns_12h: '6-20', embed_chat_turns_12h: '0', tenants_12h: '6-20',
        gateway_requests_7d: '10001-100000', tenant_requests_7d: '1001-10000', end_user_requests_7d: '0', mcp_requests_7d: '21-100',
        chat_turns_7d: '101-1000', embed_chat_turns_7d: '0', tenants_7d: '21-100',
        assistant: 'anthropic-api', sign_in: ['password', 'oidc'], mail: 'smtp', private_clickhouse: true,
        $geoip_disable: true, $process_person_profile: false,
      },
    }],
  });
  assert.equal(instanceBatch(report({ licenseId: 'lic_1' }), telemetryConfig(env)!, receivedAt).batch[0].properties.license_id, 'lic_1');
});

test('names how far an install has got', () => {
  const at = (activated: boolean, connectedProjects: string, publishedProjects: string) =>
    instanceStage({ ...contract.example, activated, totals: { ...contract.example.totals, connectedProjects, publishedProjects } });
  assert.deepEqual([at(false, '0', '0'), at(false, '1', '0'), at(false, '1', '1'), at(true, '1', '1')],
    ['installed', 'connected', 'published', 'activated']);
});
