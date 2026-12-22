// Public npm packages in packages/. The homepage tracks a smaller, monthly set.
const packages = [
  'agent', 'cli', 'clickhouse', 'cloud-client', 'datasets', 'deployment',
  'mcp', 'protocol', 'protocol-conformance', 'react', 'serve',
];

export async function totalNpmDownloads(now = new Date(), request = fetch): Promise<number> {
  const yesterday = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);
  const counts: Promise<number>[] = [];

  // npm silently truncates long ranges. Count disjoint years since the first releases.
  for (let year = 2025; year <= Number(yesterday.slice(0, 4)); year++) {
    const start = `${year}-01-01`;
    const end = yesterday < `${year}-12-31` ? yesterday : `${year}-12-31`;
    for (const name of packages) {
      counts.push(fetchCount(request, `@hypequery/${name}`, start, end));
    }
  }

  return (await Promise.all(counts)).reduce((total, count) => total + count, 0);
}

async function fetchCount(request: typeof fetch, name: string, start: string, end: string): Promise<number> {
  const response = await request(`https://api.npmjs.org/downloads/point/${start}:${end}/${name}`, {
    signal: AbortSignal.timeout(5000),
    next: { revalidate: 86400 },
  });
  if (!response.ok) throw new Error(`npm downloads unavailable for ${name}`);
  const data = await response.json();
  if (data.package !== name || data.start !== start || data.end !== end ||
      !Number.isSafeInteger(data.downloads) || data.downloads < 0) {
    throw new Error(`Invalid npm download count for ${name}`);
  }
  return data.downloads;
}
