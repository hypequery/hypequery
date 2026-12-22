import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import { publicSigningJwk } from "./verify";

/**
 * Short, so a revoked key leaves a customer's caches within a minute. The
 * gateway itself never reads this document: it checks each token's key in
 * Postgres per request, so revocation there is immediate either way.
 */
const JWKS_CACHE_SECONDS = 60;

const JWKS_HEADERS = {
  // Public keys only: any service may read them, from a browser or not.
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
};

/**
 * A project's active managed signing keys as a JWKS document (RFC 7517;
 * decision 0019 §15), served on its customer origin at
 * `/.well-known/jwks.json` so the customer's own services can verify the
 * agent tokens their backend signs. Revoked keys are not listed; a project
 * with no active key lists none.
 */
export async function handleSigningKeysJwksRequest(
  request: Request,
  target: ProtocolDeploymentReleaseTarget,
  readKeys: (
    target: ProtocolDeploymentReleaseTarget,
  ) => Promise<readonly { readonly kid: string; readonly publicKey: string }[]> = async (t) =>
    (await import("./store")).listActiveSigningKeysForTarget(t),
): Promise<Response> {
  if (request.method === "OPTIONS")
    return new Response(null, { status: 204, headers: JWKS_HEADERS });
  if (request.method !== "GET" && request.method !== "HEAD")
    return Response.json(
      { error: { code: "HQ_CLOUD_METHOD_NOT_ALLOWED", message: "Method not allowed." } },
      { status: 405, headers: { Allow: "GET, HEAD, OPTIONS", "Cache-Control": "no-store" } },
    );
  const keys = await readKeys(target);
  return Response.json(
    { keys: keys.map(publicSigningJwk) },
    {
      headers: {
        ...JWKS_HEADERS,
        "Cache-Control": `public, max-age=${JWKS_CACHE_SECONDS}`,
      },
    },
  );
}
