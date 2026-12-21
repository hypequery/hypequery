import { NextResponse, type NextRequest } from 'next/server';
import { wantsMarkdown } from '@/lib/markdown-negotiation';
import { htmlPathFor, markdownPathFor, twinFor } from '@/lib/markdown-twin';
import { siteUrl } from '@/lib/site';
import {
  analyticsRelayDestination,
  analyticsRelayRequestHeaders,
  isAnalyticsRelayPath,
} from '@/lib/analytics-relay';
/**
 * Markdown twins for agents.
 *
 * Every page under MD_ROOTS, and every hand-built page in HTML_TWIN_PAGES
 * (lib/markdown-twin.ts), has a Markdown copy served by the `/llms.mdx/...`
 * route handlers. A request gets the Markdown when it asks
 * for it in any of three ways: a `.md` suffix, `Accept: text/markdown`, or a
 * known agent / HTTP-library user agent that is not a real browser (see
 * lib/markdown-negotiation.ts). HTML and Markdown carry the same
 * content and the HTML URL stays canonical, so this is not cloaking.
 * Everything else passes through with a `Link` header pointing at /llms.txt.
 */
// Files with an extension other than the twin suffixes (.png, .xml, llms.txt, ...).
const STATIC_FILE = /\.(?!mdx?$)[a-z0-9]+$/i;

export function proxy(request: NextRequest) {
  const response = route(request);
  // The Cloudflare preview address is a copy of the site; keep it out of search.
  if (request.nextUrl.hostname.endsWith('.workers.dev')) response.headers.set('X-Robots-Tag', 'noindex, nofollow');
  return response;
}

function route(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (isAnalyticsRelayPath(pathname)) return relay(request);
  if (STATIC_FILE.test(pathname)) return NextResponse.next();
  const twin = twinFor(pathname);
  const markdown = wantsMarkdown({
    pathname,
    accept: request.headers.get('accept'),
    userAgent: request.headers.get('user-agent'),
    secFetchMode: request.headers.get('sec-fetch-mode'),
  });

  if (twin && markdown) {
    const url = request.nextUrl.clone();
    url.pathname = twin;
    const response = NextResponse.rewrite(url);
    response.headers.set('Vary', 'Accept, User-Agent');
    // The HTML page is the canonical version of every twin.
    const canonical = new URL(htmlPathFor(pathname), siteUrl).toString();
    response.headers.set('Link', `<${canonical}>; rel="canonical", </llms.txt>; rel="llms-txt"`);
    // Only the suffixed URLs (/docs/x.md, /docs/x.mdx) are separate documents to keep
    // out of search. A twin negotiated at the page's own URL (AI search crawlers such
    // as OAI-SearchBot and Claude-SearchBot get one by user agent) must not say
    // noindex: that would ask those engines to drop the real page.
    if (pathname !== htmlPathFor(pathname)) response.headers.set('X-Robots-Tag', 'noindex, nofollow');
    return response;
  }

  const response = NextResponse.next();
  if (twin) {
    // Advertise the twin on the HTML response too, for agents that read headers
    // (a HEAD request) before deciding what to fetch.
    const markdownUrl = new URL(markdownPathFor(pathname), siteUrl).toString();
    response.headers.set('Link', `</llms.txt>; rel="llms-txt", <${markdownUrl}>; rel="alternate"; type="text/markdown"`);
    response.headers.set('Vary', 'Accept, User-Agent');
  } else {
    response.headers.set('Link', '</llms.txt>; rel="llms-txt"');
  }
  return response;
}

/**
 * First-party analytics relay (lib/analytics-relay.ts). It forwards to the
 * vendor without our cookies or auth headers: the browser sends root-scoped
 * cookies, such as the CMS session, with these same-origin requests.
 */
function relay(request: NextRequest) {
  const destination = analyticsRelayDestination(request.nextUrl.pathname, request.nextUrl.search);
  if (!destination) return new NextResponse(null, { status: 404 });
  return NextResponse.rewrite(destination, {
    request: { headers: analyticsRelayRequestHeaders(request.headers) },
  });
}

export const config = {
  // Every route except Next internals, API routes and the twins themselves. This
  // includes the analytics relay (/_hq/...), which must pass through `relay()`.
  // Static files are skipped in the function body. Next reads this literal at
  // build time, so it stays inline; analytics-relay.test.ts checks it.
  matcher: ['/((?!_next/|api/|llms\\.mdx/).*)'],
};
