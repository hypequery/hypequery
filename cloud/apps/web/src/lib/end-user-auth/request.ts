import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import { serverEnvironment } from "@/lib/config/server-environment";
import { extractCustomerJwtBearer } from "@/lib/embed-jwt/verify";
import type { EmbedAuthentication } from "../embed-tokens/authenticate";
import { extractEmbedBearerToken } from "../embed-tokens/token";

/**
 * Whether a request carries an end-user token: a hypequery-minted one
 * (`hqemb_`), or any other JWT: one signed with a managed signing key
 * or a customer-issued one.
 * Gateway credentials (`hqgw_`) and sessions are handled elsewhere.
 */
export function isEndUserRequest(request: Request): boolean {
  const authorization = request.headers.get("authorization") ?? "";
  return /^Bearer\s+(hqemb_|eyJ)/i.test(authorization);
}

/**
 * Authenticates the end user behind a minted, managed-key or customer-issued token. The
 * authenticators read the database, so they load on first use and importing
 * this module stays cheap.
 */
export async function authenticateEndUserRequest(
  request: Request,
  target: ProtocolDeploymentReleaseTarget,
): Promise<EmbedAuthentication> {
  const authorization = request.headers.get("authorization");
  const tenantHeader = request.headers.get("x-hypequery-tenant-id") ?? undefined;
  if (/^Bearer\s+hqemb_/i.test(authorization ?? "")) {
    const token = extractEmbedBearerToken(authorization);
    return token
      ? (await import("../embed-tokens/authenticate")).authenticateEmbedToken(
          token,
          target,
          serverEnvironment().embedSigningKeys,
          tenantHeader,
        )
      : { ok: false, reason: "unauthenticated" };
  }
  const jwt = extractCustomerJwtBearer(authorization);
  if (!jwt) return { ok: false, reason: "unauthenticated" };
  // A managed signing key's token first (decision 0019 §15); one
  // naming none of the project's keys goes to the customer's issuer.
  const managed = await (
    await import("@/lib/signing-keys/authenticate")
  ).authenticateSigningKeyJwt(jwt, target, tenantHeader);
  return (
    managed ??
    (await import("@/lib/embed-jwt/authenticate")).authenticateCustomerJwt(
      jwt,
      target,
      tenantHeader,
    )
  );
}

/** The response for a refused end-user token. */
export function endUserRefusal(
  reason: Extract<EmbedAuthentication, { ok: false }>["reason"],
): Response {
  const [status, code, message, headers] =
    reason === "not-configured"
      ? [
          503,
          "HQ_CLOUD_EMBED_NOT_CONFIGURED",
          "Embedded chat is not configured for this deployment.",
          {},
        ]
      : reason === "tenant-forbidden"
        ? [
            403,
            "HQ_CLOUD_GATEWAY_TENANT_FORBIDDEN",
            "This end user's tenant or permission set is not available.",
            {},
          ]
        : [
            401,
            "HQ_CLOUD_GATEWAY_UNAUTHENTICATED",
            "The end-user token is invalid or expired.",
            { "WWW-Authenticate": "Bearer" },
          ];
  return Response.json(
    { error: { code, message } },
    { status, headers: { "Cache-Control": "no-store", ...headers } },
  );
}

/**
 * Refuses an end-user token with the same response as `endUserRefusal`, and
 * records the specific cause in the owning project's history when the token
 * proved which project it is for. Callers can't tell the causes apart;
 * the customer can, on its Logs page.
 */
export async function refuseEndUserRequest(
  failure: Extract<EmbedAuthentication, { ok: false }>,
  request: Request,
  logged: { readonly transport?: "rest" | "mcp"; readonly path?: string } = {},
): Promise<Response> {
  const response = endUserRefusal(failure.reason);
  if (failure.refusal) {
    const { recordAccessRefusal, refusalPath } =
      await import("@/lib/request-logs/access-refusal-recorder");
    await recordAccessRefusal(
      failure.refusal,
      {
        transport: logged.transport ?? "rest",
        method: request.method,
        path: logged.path ?? refusalPath(request),
      },
      response,
    );
  }
  return response;
}
