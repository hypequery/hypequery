import { defineCloudflareConfig } from '@opennextjs/cloudflare';
import r2IncrementalCache from '@opennextjs/cloudflare/overrides/incremental-cache/r2-incremental-cache';
import { withRegionalCache } from '@opennextjs/cloudflare/overrides/incremental-cache/regional-cache';
import doQueue from '@opennextjs/cloudflare/overrides/queue/do-queue';

// Pages and cached data live in R2, with a copy in each Cloudflare region's
// cache so most requests never reach R2. The Durable Object queue runs the
// time-based refreshes (`revalidate = 3600`) once each instead of per visitor.
//
// No tag cache: nothing in production calls revalidatePath/revalidateTag (the
// blog CMS is switched off). Add one before turning the CMS back on.
export default defineCloudflareConfig({
  incrementalCache: withRegionalCache(r2IncrementalCache, { mode: 'long-lived' }),
  queue: doQueue,
});
