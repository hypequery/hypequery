import { NextResponse } from "next/server";
import { z } from "zod";
import { TENANT_ID } from "@/lib/id-patterns";

/**
 * The REST gateway's own answers: never cached, errors as `{ error: { code,
 * message } }`. Codes and messages are public API; keep them exact.
 */

const noStoreHeaders = { "Cache-Control": "no-store" };

export function gatewayJson(body: unknown, status: number, headers: HeadersInit = {}) {
  return NextResponse.json(body, {
    status,
    headers: { ...noStoreHeaders, ...Object.fromEntries(new Headers(headers)) },
  });
}

export function gatewayError(
  status: number,
  code: string,
  message: string,
  headers: HeadersInit = {},
) {
  return gatewayJson({ error: { code, message } }, status, headers);
}

export const gatewayNotFound = () =>
  gatewayError(404, "HQ_CLOUD_GATEWAY_NOT_FOUND", "Gateway resource not found.");

const tenantIdSchema = z.string().trim().min(1).max(128).regex(TENANT_ID);

/**
 * The tenant a request names in `x-hypequery-tenant-id`: none when the header
 * is absent, or `invalid` when it isn't a tenant identifier. Whether the
 * caller may name one is each caller's own rule.
 */
export function parseTenantHeader(
  request: Request,
): { readonly ok: true; readonly tenantId: string | undefined } | { readonly ok: false } {
  const header = request.headers.get("x-hypequery-tenant-id");
  if (header === null) return { ok: true, tenantId: undefined };
  const parsed = tenantIdSchema.safeParse(header);
  return parsed.success ? { ok: true, tenantId: parsed.data } : { ok: false };
}

export const tenantInvalid = () =>
  gatewayError(400, "HQ_CLOUD_GATEWAY_TENANT_INVALID", "The gateway tenant identifier is invalid.");
