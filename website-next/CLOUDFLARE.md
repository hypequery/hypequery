# hypequery.com on Cloudflare

The website runs as a Cloudflare Worker, built with the
[OpenNext adapter](https://opennext.js.org/cloudflare). The same code still
builds and runs on Vercel, which is kept as a fallback for now.

Preview (not indexed): https://hypequery-website.lureilly1.workers.dev

**hypequery.com is served by the Worker since 2026-12-01.** See "How the domain
reaches the Worker" for the moving parts, how to roll back, and "Cutover
checklist" for what is left.

## How the domain reaches the Worker

All of this is set in the Cloudflare dashboard (zone `hypequery.com`), not in
`wrangler.jsonc`:

- **Worker route** `hypequery.com/*` → `hypequery-website` (Worker → Domains).
  It is a route on the existing apex record, not a custom domain: the apex `A`
  record still points at Vercel (`216.198.79.1`) but is proxied, so the route
  answers every request and Vercel is never reached. Wrangler leaves routes it
  does not know about alone, so deploys do not remove it. If you move it into
  `wrangler.jsonc`, the Workers Builds API token needs Workers Routes edit on the zone.
- **`www` redirect:** redirect rule "www to apex", `https://www.hypequery.com/*`
  → `https://hypequery.com/${1}`, 301, query string kept. The `www` CNAME is
  proxied, so the rule answers before anything else; it never reaches the Worker.
- **SSL/TLS → Edge Certificates:** Always Use HTTPS on (http → https, 301);
  HSTS on, max-age 12 months (the dashboard maximum; Vercel sent 2 years), no
  `includeSubDomains`, no preload. The Universal certificate covers the apex and `*.hypequery.com`.
- **DNS-only (not proxied):** `app` (the cloud app), mail, Resend, the newsletter
  subdomain and verification records. Only the apex and `www` are proxied.
- **AI Crawl Control:** no crawler is blocked. Bot Preference Sync (rewrites
  `robots.txt`) and Email Address Obfuscation are off. Keep it that way: both
  change what search engines and AI crawlers see.

**Roll back to Vercel:** in DNS, set the apex `A` and `www` CNAME back to
DNS-only. Traffic returns to Vercel within the record TTL (5 minutes); the route
and redirect rule then do nothing. This works until the domain is removed from
the Vercel project (checklist step 11).

## Deploys

Workers Builds deploys the Worker on every push to `main` that changes a file
under `website-next/`. Settings (Worker `hypequery-website` → Settings → Builds):

| Setting | Value |
| --- | --- |
| Repository, branch | `hypequery/hypequery`, `main` |
| Root directory | `website-next` |
| Build command | `git fetch --unshallow \|\| true; npm ci` |
| Deploy command | `npm run cf:deploy` |
| Build watch paths | include `website-next/*` |
| Build variables | `NEXT_PUBLIC_GA_MEASUREMENT_ID`, `SKIP_DEPENDENCY_INSTALL=1`, `NODE_VERSION=22` |
| Preview builds | off (`preview_urls` is off in `wrangler.jsonc` too) |

Why the build command and variables look like this:

- **`SKIP_DEPENDENCY_INSTALL=1` and `npm ci`.** Workers Builds reads
  `packageManager` (pnpm) from the repository's top-level `package.json` and runs
  `pnpm install` for the monorepo workspace. `website-next` is not in that
  workspace; it has its own `package-lock.json`. Without these, the site's
  dependencies are never installed and the deploy fails with
  `opennextjs-cloudflare: not found`.
- **`git fetch --unshallow`.** Workers Builds clones shallow; sitemap `lastmod`
  and docs `dateModified` need the full history (see Commands).
- **`NODE_VERSION=22`** matches the CI `website` job. The build image defaults to Node 24.

Runtime secrets are set on the Worker itself and survive deploys. Build logs are
under the Worker's Deployments tab.

## Commands

```bash
npm run cf:preview   # build, then run the Worker locally with wrangler
npm run cf:deploy    # build, fill the R2 page cache, deploy the Worker
```

Build with a full Git history (not a shallow clone): sitemap `lastmod` and the
docs `dateModified` are read from `git log`.

## What the site used on Vercel, and what replaces it

| On Vercel | On Cloudflare | Notes |
| --- | --- | --- |
| Serverless functions (`/api/telemetry`, `/api/search`, `/og`, dynamic pages) | The Worker | |
| ISR and the Data Cache (homepage, `/changelog`, `/clickhouse-saas-analytics` refresh hourly) | R2 bucket `hypequery-website-cache`, a regional cache in front of it, and a Durable Object queue for the refreshes | `open-next.config.ts` |
| `src/proxy.ts` (Markdown for agents, `Link` headers) | Runs inside the Worker | OpenNext calls Node.js middleware "experimental" on Cloudflare; see Risks |
| Redirects and rewrites in `next.config.ts` | Same file, applied by the adapter | Needed `path-to-regexp` 6 for the adapter (`overrides` in `package.json`) |
| Firewall rule "CLI telemetry rate limit" (100 requests / 60 s, 429) | `ratelimits` binding `TELEMETRY_RATE_LIMITER`, same numbers, per client IP | Counted per Cloudflare location, so slightly looser than one global counter |
| Vercel Blob store `hypequery-blog-cms` | Not carried over | See "Blog CMS" |
| Environment variables | `wrangler secret put` for the three secrets; `NEXT_PUBLIC_GA_MEASUREMENT_ID` at build time | See Cutover |
| Image optimisation | Not used | `next/image` only renders SVGs here |
| Vercel Analytics, Speed Insights, cron jobs | Not used | The site uses Umami, Google Analytics and PostHog |
| `VERCEL_DEEP_CLONE` | Not needed | It is not set on Vercel either; see "Differences" |

### Blog CMS

`/cms` is switched off in production today: no `CMS_ADMIN_PASSWORD` is set, and
the login page says so. The live blog sitemap lists exactly the Markdown posts
in `content/blog` (52 URLs, identical on both deployments), so the Blob store
adds nothing to the live site. On Cloudflare the blog is those Markdown posts,
bundled at build time by `scripts/generate-seed-posts.mts` because a Worker has
no project files to read at runtime. Saving in the CMS returns a clear error.

To bring the CMS back on Cloudflare it needs a store (R2 would do) and a tag
cache in `open-next.config.ts` so `revalidatePath` works.

## Checked against the live site (2026-11-29)

- All 332 sitemap URLs: same status (200) on both.
- On all 332: same title, meta description, canonical, meta robots, Open Graph
  and Twitter tags, `h1`, and visible word count within 2%.
- Structured data identical on 195 pages; on the 137 docs pages the only
  difference is the extra `dateModified` described below.
- Same URL lists in all seven sitemaps, same `robots.txt`, `llms.txt`, RSS feeds.
- Same redirects (seven sampled, 308 with the same target), same 404s, same
  Markdown responses for `.md` URLs, `Accept: text/markdown` and agent user agents.

## Differences from Vercel

- **Docs dates appear.** Built with full Git history, the docs pages gain
  `dateModified` in their structured data and `lastmod` in the sitemap. Vercel
  builds from a shallow clone, so the live site has neither. This is what the
  code intends, but it is a change search engines will see.
- **Homepage Markdown link.** The preview's homepage has
  `<link rel="alternate" type="text/markdown" href="/index.md">`; the live one
  does not, though the code asks for it on both.
- **No font or CSS preload `Link` headers** on dynamic pages (`/blog`, `/cms`). Vercel adds them.
- **Every page request runs the Worker.** Vercel serves prerendered pages from
  its CDN without running a function; here only files under `/_next/static`
  and `public/` skip the Worker. The Markdown twins of hand-built pages
  (`/llms.mdx/pages/...`) were cached by Vercel's CDN for a day; here they are
  rebuilt on each request.
- **Preview host is `noindex`.** `src/proxy.ts` adds `X-Robots-Tag: noindex, nofollow` on `*.workers.dev`.
- **No deploy previews per pull request.** Preview builds are off in Workers Builds.
- **HSTS is 12 months, not 2 years,** and `http://www` takes two hops (https,
  then apex) where Vercel took one. Both are harmless for search.
- **Not yet observed:** an hourly refresh completing on the deployed Worker, and
  a real CLI telemetry event accepted (malformed requests get the same 400/415 as Vercel).

## Cost

Vercel reported about 719,000 requests and 10 GB transferred in the last 30
days. Workers Paid ($5/month) includes 10 million requests and 30 million CPU
milliseconds a month; static asset requests are free and there is no charge
for bandwidth. R2 holds about 230 MB of cached pages (10 GB included), and the
Durable Object queue only runs for the hourly refreshes (1 million requests
included). Expected extra cost: none.

## Risks

- **Node.js middleware is experimental in OpenNext on Cloudflare.** `src/proxy.ts`
  depends on it. It behaved identically to Vercel in every check above, but an
  adapter upgrade could break it; re-run the comparison after upgrades.
- **Worker size.** The bundle is 10.3 MB compressed, about the size Workers Paid
  allows (10 MB). It deployed, but a larger site may be refused. Source maps are not
  uploaded because they exceed the 60 MiB limit.
- **Rate limit is approximate**, per Cloudflare location.

## Cutover checklist

Do these in order. Steps marked (you) need a password, token or dashboard login.

Steps 1 to 9 are done (2026-12-01); 10 and 11 are left.

1. **Merge this PR.** Vercel keeps serving the site unchanged. Done (#1066).
2. **Set the Worker's secrets** (you), from `website-next/`, pasting the values from Vercel:
   `npx wrangler secret put POSTHOG_PROJECT_TOKEN`, then `POSTHOG_HOST`, then `TELEMETRY_PROJECT_HMAC_SECRET`.
   Check: `POST /api/telemetry` on the preview with a valid event returns 202.
   Done. `POSTHOG_HOST` is not set, so events go to the US default, as on Vercel.
   `TELEMETRY_PROJECT_HMAC_SECRET` is a new key, so hashed project IDs in PostHog
   change from the cutover onwards.
3. **Rebuild with Google Analytics on.** Done; Workers Builds now sets
   `NEXT_PUBLIC_GA_MEASUREMENT_ID` on every build.
4. **Choose how deploys happen after cutover.** Done: Workers Builds, see "Deploys".
5. **Add hypequery.com to Cloudflare** (you). DNS is at Namecheap today. Before
   changing nameservers, copy every record from Namecheap's Advanced DNS page and
   compare Cloudflare's answers with the current ones. Known records:
   - `MX` Zoho EU (`mx`, `mx2`, `mx3.zoho.eu`), `TXT` SPF `include:zohomail.eu`, `zoho-verification`
   - `TXT` `_dmarc`, two `google-site-verification` records
   - `resend._domainkey` (DKIM) and the `send` subdomain (`MX` and SPF) for Resend
   - `app.hypequery.com` (`A`, the cloud app; keep it DNS-only)
   - any DKIM selectors not visible from outside
   Keep the apex and `www` pointing at Vercel (`A 216.198.79.1`, `www` CNAME to
   `vercel-dns`) as DNS-only records, so the nameserver change itself moves nothing.
   Done: all 17 Namecheap records copied, every record DNS-only, answers match.
   "Bot Preference Sync" (rewrites `robots.txt`) and "Email Address Obfuscation"
   (rewrites HTML) are off on the zone.
6. **Change the nameservers at Namecheap** (you). Wait until Cloudflare shows the zone as active.
   Done: `elle` and `julian.ns.cloudflare.com` at the registry since 2026-12-01.
7. **Redirect `www` to the apex** with a Cloudflare redirect rule (301, path and
   query kept), as Vercel does today. Create it before step 8, so `www` never
   serves a duplicate copy of the site with a 200 once it points at Cloudflare.
   Done.
8. **Attach the domain to the Worker**, only after the zone is active.
   Done, differently from first planned: a dashboard route `hypequery.com/*` plus
   proxying the existing apex record, instead of custom domains in
   `wrangler.jsonc`. That needed no DNS record changes and no certificate wait,
   and keeps a one-click rollback. See "How the domain reaches the Worker".
9. **Check the live domain:** run the comparison again, check `robots.txt` and
   response headers on hypequery.com itself (zone settings apply only there),
   submit `sitemap.xml` in Search Console, send one CLI telemetry event, watch
   the Worker's logs for errors.
   Done on hypequery.com through Cloudflare: all 333 sitemap URLs return 200;
   `robots.txt` identical; no `X-Robots-Tag`; canonicals on `https://hypequery.com`;
   Googlebot user agent gets 200; Markdown for agents works; `www` returns 301 to
   the apex with path and query; HSTS present; time to first byte about
   0.1–0.3 s on most pages. The sitemap URL is unchanged, so resubmitting it in
   Search Console is optional; watch Crawl stats and Page indexing for a week or two.
10. **Turn off the preview address:** `"workers_dev": false` in `wrangler.jsonc`.
11. **After a few quiet days:** remove the domain from the Vercel project, then
    decide on the Vercel plan. applyzero.io, appstacked.io and localprime-directory
    are on the same Vercel team and stop working if it goes over the Hobby limits.
