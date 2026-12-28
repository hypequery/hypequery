import { DEFAULT_PROTOCOL_DEPLOYMENT_BUNDLE_LIMITS } from "@hypequery/protocol";
import type { z } from "zod";

export class RequestBodyTooLargeError extends Error {}

/**
 * Reads a request body as UTF-8 text, refusing it once it exceeds `maxBytes`.
 *
 * Checks a declared `content-length` first, then counts streamed bytes, so a
 * chunked body without a length is cut off at the limit instead of being read
 * in full. Throws `RequestBodyTooLargeError`, or a `TypeError` for invalid UTF-8.
 */
export async function readBoundedBody(request: Request, maxBytes: number): Promise<string> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isSafeInteger(declared) && declared > maxBytes) {
    throw new RequestBodyTooLargeError();
  }
  if (!request.body) return "";

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        void reader.cancel().catch(() => undefined);
        throw new RequestBodyTooLargeError();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

/** The most a signed-in screen's JSON request may hold, unless it carries a whole model. */
export const MAX_JSON_BODY_BYTES = 4 * 1024 * 1024;

/**
 * The most a request carrying a whole model may hold: the largest model that
 * can be deployed, and room for the edit sent beside it.
 */
export const MAX_MODEL_BODY_BYTES =
  DEFAULT_PROTOCOL_DEPLOYMENT_BUNDLE_LIMITS.maxDeploymentBytes + MAX_JSON_BODY_BYTES;

/**
 * A request's JSON body, or null when it is too large, not UTF-8 or not JSON.
 * For routes whose schema refuses null with a message of its own.
 */
export async function readJson(
  request: Request,
  maxBytes: number = MAX_JSON_BODY_BYTES,
): Promise<unknown> {
  try {
    return JSON.parse(await readBoundedBody(request, maxBytes));
  } catch {
    return null;
  }
}

export type JsonBodyIssue = { readonly path: string; readonly message: string };

/** Why a JSON body was refused, for each caller to word in its own envelope. */
export type JsonBodyResult<T> =
  | { readonly ok: true; readonly data: T }
  | {
      readonly ok: false;
      /** Over `maxBytes`; not UTF-8 JSON; JSON the schema rejects (`issues` says where). */
      readonly reason: "too-large" | "not-json" | "invalid";
      readonly issues: readonly JsonBodyIssue[];
    };

/**
 * A request's JSON body, at most `maxBytes`, parsed by `schema`. Never
 * throws: a body too large, not JSON, or invalid comes back as a reason,
 * with zod's issues for an invalid one.
 */
export async function readJsonBody<T>(
  request: Request,
  schema: z.ZodType<T>,
  maxBytes: number,
): Promise<JsonBodyResult<T>> {
  let body: unknown;
  try {
    body = JSON.parse(await readBoundedBody(request, maxBytes));
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof RequestBodyTooLargeError ? "too-large" : "not-json",
      issues: [],
    };
  }
  const parsed = schema.safeParse(body);
  if (parsed.success) return { ok: true, data: parsed.data };
  return {
    ok: false,
    reason: "invalid",
    issues: parsed.error.issues.map((issue) => ({
      path: issue.path.map(String).join("."),
      message: issue.message,
    })),
  };
}
