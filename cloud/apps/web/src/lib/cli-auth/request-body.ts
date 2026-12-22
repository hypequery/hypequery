import { readBoundedBody } from "@/lib/http/bounded-body";

/**
 * The most a CLI sign-in request may send. Every field is short and capped by
 * its schema, and most of these routes take requests from anyone, so a larger
 * body is cut off rather than read into memory.
 */
export const MAX_CLI_BODY_BYTES = 16 * 1024;

/** The body as text, or null when it is too large, unreadable or not UTF-8. */
export function readCliBody(request: Request): Promise<string | null> {
  return readBoundedBody(request, MAX_CLI_BODY_BYTES).catch(() => null);
}

/** The body as JSON, or null when it can't be read as any. */
export async function readCliJson(request: Request): Promise<unknown> {
  const text = await readCliBody(request);
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
