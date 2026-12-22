import { totalNpmDownloads } from '@/lib/npm-total';

// Shields.io endpoint for the repository README. Never show a partial total.
export async function GET(): Promise<Response> {
  const badge = { schemaVersion: 1, label: 'npm downloads' };
  try {
    const total = await totalNpmDownloads();
    const message = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 2 }).format(total);
    return Response.json({ ...badge, message: `${message} total`, color: 'blue' }, {
      headers: { 'Cache-Control': 'public, s-maxage=21600, stale-while-revalidate=86400' },
    });
  } catch {
    return Response.json({ ...badge, message: 'unavailable', color: 'lightgrey', isError: true });
  }
}
