import { describe, it, expect, vi, afterEach } from 'vitest';
import { ClickHouseAdapter } from '../adapters/clickhouse-adapter.js';
import { createSettingsChecker, DEFAULT_ALLOWED_SETTINGS } from '../utils/settings-policy.js';
import { isPlainIdentifier, isPlainIdentifierPath, quoteIdentifier } from '../utils/identifiers.js';

function mockClient() {
  return { query: vi.fn().mockResolvedValue({ json: vi.fn().mockResolvedValue([]) }) };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('settings policy', () => {
  it('enforces the allowlist unless the policy turns it off', () => {
    const settings = { allow_experimental_object_type: 1 } as any;
    expect(() => createSettingsChecker()(settings)).toThrow(/not on the settings allowlist/);
    expect(() => createSettingsChecker({ allow: ['allow_experimental_object_type'] })(settings)).not.toThrow();
    expect(() => createSettingsChecker({ mode: 'off' })(settings)).not.toThrow();
  });

  it('allows every setting the Cloud executor and the adapter send', () => {
    const check = createSettingsChecker({ mode: 'enforce' });
    expect(() => check({
      readonly: 2,
      cancel_http_readonly_queries_on_client_close: 1,
      max_execution_time: 30,
      timeout_overflow_mode: 'throw',
      max_threads: 4,
      max_memory_usage: '1000000',
      max_result_rows: '1000',
      max_result_bytes: '1000000',
      result_overflow_mode: 'throw',
      output_format_json_quote_64bit_integers: 1,
      output_format_arrow_compression_method: 'none',
      date_time_input_format: 'best_effort',
    } as any)).not.toThrow();
  });

  it('allows the setting datasets sends when it reads a source with FINAL', () => {
    expect(() => createSettingsChecker({ mode: 'enforce' })({ optimize_move_to_prewhere_if_final: 0 } as any)).not.toThrow();
  });

  it('enforce rejects unlisted settings unless allowed explicitly', () => {
    expect(() => createSettingsChecker({ mode: 'enforce' })({ allow_experimental_object_type: 1 } as any))
      .toThrow(/"allow_experimental_object_type" is not on the settings allowlist/);
    expect(() => createSettingsChecker({ mode: 'enforce', allow: ['allow_experimental_object_type'] })(
      { allow_experimental_object_type: 1 } as any,
    )).not.toThrow();
  });

  it('warn reports each unlisted setting once', () => {
    const emitWarning = vi.spyOn(process, 'emitWarning').mockImplementation(() => {});
    const check = createSettingsChecker({ mode: 'warn' });
    check({ custom_a: 1, custom_b: 2 } as any);
    check({ custom_a: 1 } as any);
    expect(emitWarning).toHaveBeenCalledTimes(2);
    expect(emitWarning.mock.calls[0]![1]).toMatchObject({ code: 'HYPEQUERY_UNLISTED_SETTING' });
  });

  it('is checked by the adapter for connection and per-query settings', async () => {
    expect(() => new ClickHouseAdapter({
      client: mockClient() as any,
      clickhouse_settings: { custom_x: 1 } as any,
    })).toThrow(/custom_x/);

    const client = mockClient();
    const adapter = new ClickHouseAdapter({ client: client as any });
    await expect(adapter.query('SELECT 1', [], { clickhouseSettings: { custom_y: 1 } as any })).rejects.toThrow(/custom_y/);
    expect(client.query).not.toHaveBeenCalled();
  });

  it('checks settings the client reads from the connection URL', () => {
    for (const key of ['ch_max_partitions_per_insert_block', 'clickhouse_setting_max_partitions_per_insert_block']) {
      expect(() => new ClickHouseAdapter({
        url: `http://localhost:8123?${key}=7`,
        settingsPolicy: { mode: 'enforce' },
      })).toThrow(/max_partitions_per_insert_block/);
    }
    // URL and object settings are checked together; listed names still pass.
    expect(() => new ClickHouseAdapter({
      url: new URL('http://localhost:8123/db?ch_max_threads=4&http_header_x=1'),
      clickhouse_settings: { max_execution_time: 5 },
      settingsPolicy: { mode: 'enforce' },
    })).not.toThrow();
    expect(() => new ClickHouseAdapter({
      url: 'http://localhost:8123?ch_custom_z=1',
      settingsPolicy: { mode: 'enforce', allow: ['custom_z'] },
    })).not.toThrow();
  });

  it('keeps the default list free of duplicates', () => {
    expect(new Set(DEFAULT_ALLOWED_SETTINGS).size).toBe(DEFAULT_ALLOWED_SETTINGS.length);
  });
});

describe('identifier helpers', () => {
  it('recognises plain identifiers and paths', () => {
    expect(isPlainIdentifier('events_2026')).toBe(true);
    expect(isPlainIdentifier('_x')).toBe(true);
    expect(isPlainIdentifier('2events')).toBe(false);
    expect(isPlainIdentifier('user id')).toBe(false);
    expect(isPlainIdentifier('a.b')).toBe(false);
    expect(isPlainIdentifierPath('db.events')).toBe(true);
    expect(isPlainIdentifierPath('db..events')).toBe(false);
    expect(isPlainIdentifierPath('')).toBe(false);
  });

  it('quotes any identifier with escaped backticks and backslashes', () => {
    expect(quoteIdentifier('user id')).toBe('`user id`');
    expect(quoteIdentifier('a`b')).toBe('`a\\`b`');
    expect(quoteIdentifier('a\\b')).toBe('`a\\\\b`');
    expect(() => quoteIdentifier('')).toThrow(/empty/);
    expect(() => quoteIdentifier('a\0b')).toThrow(/NUL/);
  });
});
