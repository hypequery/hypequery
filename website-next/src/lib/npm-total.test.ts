import assert from 'node:assert/strict';
import { test } from 'node:test';
import { totalNpmDownloads } from './npm-total';

test('counts each published package once per year through yesterday UTC', async () => {
  const calls = new Set<string>();
  const total = await totalNpmDownloads(new Date('2026-01-02T00:01:00Z'), async url => {
    const [, range, name] = new URL(String(url)).pathname.match(/^\/downloads\/point\/([^/]+)\/(.+)$/)!;
    const [start, end] = range.split(':');
    calls.add(`${name} ${range}`);
    return Response.json({ package: name, start, end, downloads: 10 });
  });
  assert.equal(total, 220);
  assert.equal(calls.size, 22);
  assert.ok(calls.has('@hypequery/clickhouse 2025-01-01:2025-12-31'));
  assert.ok(calls.has('@hypequery/clickhouse 2026-01-01:2026-01-01'));
});

test('rejects a partial total when npm truncates a range', async () => {
  const request = async (url: Parameters<typeof fetch>[0]) => Response.json({
    package: String(url).slice(String(url).indexOf('@')),
    start: '2025-02-01',
    end: '2025-12-31',
    downloads: 1,
  });
  await assert.rejects(totalNpmDownloads(new Date('2026-01-01T00:00:00Z'), request), /Invalid npm/);
});
