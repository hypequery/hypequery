import { constString, jsLiteral } from "@/lib/code/js-literal";

/**
 * The code Customer access shows for each way an app identifies its users,
 *filled with this project's values. The server key is always
 * read from the server's environment, never written into the snippet.
 */

/** The environment variable every snippet reads the server key from. */
export const SERVER_KEY_ENV = "HYPEQUERY_API_KEY";

export interface MintSnippetInput {
  /** The customer origin, e.g. https://acme-prod.hypequery.app. */
  readonly customerOrigin: string;
  /** The permission set name tokens are minted with. */
  readonly permissionSet: string;
}

/** A Next.js route handler that swaps the signed-in user for a hypequery token. */
export function nextTokenRouteSnippet({ customerOrigin, permissionSet }: MintSnippetInput) {
  return `// app/api/hypequery-token/route.ts: runs on your server only.
import { getSignedInUser } from "@/lib/auth"; // your own sign-in

export async function POST() {
  const user = await getSignedInUser();
  if (!user) return new Response("Unauthorized", { status: 401 });

  const response = await fetch("${customerOrigin}/embed/tokens", {
    method: "POST",
    headers: {
      Authorization: \`Bearer \${process.env.${SERVER_KEY_ENV}}\`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      subject: user.id, // who is signed in
      tenantId: user.customerId, // which of your customers they belong to
      permissionSet: "${permissionSet}",
    }),
  });
  if (!response.ok) return new Response("Could not get a hypequery token", { status: 502 });
  const { token, expiresAt } = await response.json();
  return Response.json({ token, expiresAt });
}`;
}

/** The same token route for Express. */
export function expressTokenRouteSnippet({ customerOrigin, permissionSet }: MintSnippetInput) {
  return `// Runs on your server only. requireUser is your own sign-in middleware.
app.post("/api/hypequery-token", requireUser, async (req, res) => {
  const response = await fetch("${customerOrigin}/embed/tokens", {
    method: "POST",
    headers: {
      Authorization: \`Bearer \${process.env.${SERVER_KEY_ENV}}\`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      subject: req.user.id, // who is signed in
      tenantId: req.user.customerId, // which of your customers they belong to
      permissionSet: "${permissionSet}",
    }),
  });
  if (!response.ok) return res.status(502).send("Could not get a hypequery token");
  const { token, expiresAt } = await response.json();
  res.json({ token, expiresAt });
});`;
}

/** A server-side dataset query naming the customer with the tenant header. */
export function backendQuerySnippet(input: {
  readonly customerOrigin: string;
  readonly path: string;
  readonly body: unknown;
}) {
  return `// Server code only: the key never reaches a browser.
${constString("url", `${input.customerOrigin}${input.path}`)}
const response = await fetch(url, {
  method: "POST",
  headers: {
    Authorization: \`Bearer \${process.env.${SERVER_KEY_ENV}}\`,
    "x-hypequery-tenant-id": customer.id, // the customer this request is for
    "Content-Type": "application/json",
  },
  body: JSON.stringify(${jsLiteral(input.body, { column: 23, indent: 2, tail: 2 })}),
});
const { data } = await response.json();`;
}

/** A browser query with the user's own token, minted or from their identity provider. */
export function browserQuerySnippet(input: {
  readonly customerOrigin: string;
  readonly path: string;
  readonly body: unknown;
  /** One line that sets `token`. */
  readonly getToken: string;
}) {
  return `${input.getToken}
${constString("url", `${input.customerOrigin}${input.path}`)}
const response = await fetch(url, {
  method: "POST",
  headers: { Authorization: \`Bearer \${token}\`, "Content-Type": "application/json" },
  body: JSON.stringify(${jsLiteral(input.body, { column: 23, indent: 2, tail: 2 })}),
});
const { data } = await response.json(); // only this user's customer's rows`;
}
