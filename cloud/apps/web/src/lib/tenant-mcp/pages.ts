import { escapeHtml } from "@/lib/text/html-escape";

/**
 * The two pages the tenant authorization server shows a person:
 * what is asking for access before they sign in, and why something failed.
 * Plain server-rendered HTML with no script, under a CSP that allows none.
 */

/** Where a redirect URI sends the browser, as a person would recognise it. */
export function redirectDestination(redirectUri: string): string {
  try {
    const url = new URL(redirectUri);
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.host
      : `${url.protocol}//${url.host}`;
  } catch {
    return "the application";
  }
}

function layout(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${escapeHtml(title)}</title>
<style>
:root{color-scheme:light dark;--bg:#fafafa;--fg:#111;--dim:#666;--line:#ddd;--accent:#111}
@media (prefers-color-scheme:dark){:root{--bg:#111;--fg:#eee;--dim:#999;--line:#333;--accent:#eee}}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.5 system-ui,sans-serif}
main{max-width:420px;margin:12vh auto;padding:0 16px}
h1{font-size:18px;margin:0 0 8px}
p{color:var(--dim);margin:0 0 16px}
dl{border-top:1px solid var(--line);border-bottom:1px solid var(--line);padding:8px 0;margin:0 0 20px}
dl div{display:flex;justify-content:space-between;gap:16px;padding:4px 0}
dt{color:var(--dim)}dd{margin:0;text-align:right;word-break:break-all;font-family:ui-monospace,monospace}
form{display:flex;gap:8px}
button{flex:1;padding:8px 12px;border-radius:6px;border:1px solid var(--line);background:transparent;color:var(--fg);font:inherit;cursor:pointer}
button[value=allow]{background:var(--accent);color:var(--bg);border-color:var(--accent)}
</style>
</head>
<body><main>${body}</main></body>
</html>`;
}

export function consentPage(input: {
  readonly requestId: string;
  readonly clientName: string;
  readonly redirectUri: string;
  readonly customerOrigin: string;
  readonly providerHost: string;
}): string {
  const rows = [
    ["Application", input.clientName],
    ["Returns to", redirectDestination(input.redirectUri)],
    ["Data from", new URL(input.customerOrigin).host],
    ["Sign in at", input.providerHost],
  ]
    .map(
      ([label, value]) => `<div><dt>${escapeHtml(label!)}</dt><dd>${escapeHtml(value!)}</dd></div>`,
    )
    .join("");
  return layout(
    "Connect an MCP client",
    `<h1>Connect ${escapeHtml(input.clientName)}?</h1>
<p>This application is asking to query data on your behalf. It will see only what your account may see. Continue only if you started this from an application you trust.</p>
<dl>${rows}</dl>
<form method="post" action="/oauth/authorize/confirm">
<input type="hidden" name="request" value="${escapeHtml(input.requestId)}">
<button type="submit" name="decision" value="deny">Cancel</button>
<button type="submit" name="decision" value="allow">Continue to sign in</button>
</form>`,
  );
}

export function errorPage(title: string, message: string): string {
  return layout(title, `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>`);
}

/**
 * An HTML response that runs no script, can't be framed, and may submit its
 * form only to this origin and, after the redirect, the customer's provider.
 */
export function htmlResponse(
  html: string,
  init: {
    readonly status?: number;
    readonly formActions?: readonly string[];
    readonly headers?: Readonly<Record<string, string>>;
  } = {},
): Response {
  const formAction = ["'self'", ...(init.formActions ?? [])].join(" ");
  return new Response(html, {
    status: init.status ?? 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; form-action ${formAction}; frame-ancestors 'none'; base-uri 'none'`,
      "X-Frame-Options": "DENY",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      ...init.headers,
    },
  });
}
