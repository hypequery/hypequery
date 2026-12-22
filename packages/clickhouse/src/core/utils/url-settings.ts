/**
 * Query parameters the ClickHouse JS client turns into default settings for
 * every request: `?ch_max_threads=4` and `?clickhouse_setting_max_threads=4`
 * both become `max_threads: '4'`. Mirrors the client's own URL parsing so the
 * settings policy sees what the client will send.
 */
const URL_SETTING_PREFIXES = ['clickhouse_setting_', 'ch_'] as const;

export function settingsFromUrl(url: unknown): Record<string, string> {
  let parsed: URL;
  try {
    if (url instanceof URL) parsed = url;
    else if (typeof url === 'string') parsed = new URL(url);
    else return {};
  } catch {
    // The client rejects a malformed URL itself when it is created.
    return {};
  }

  const settings: Record<string, string> = {};
  for (const [key, value] of parsed.searchParams) {
    const prefix = URL_SETTING_PREFIXES.find(candidate => key.startsWith(candidate));
    if (prefix) settings[key.slice(prefix.length)] = value;
  }
  return settings;
}
