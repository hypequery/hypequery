import type { z } from "zod";

/**
 * Text bound for the model and the stored thread: markup escaped, so data
 * can't close a prompt section, and NUL removed, since Postgres jsonb rejects
 * it raw or as an escape.
 */
export const forModel = (text: string) =>
  text.replaceAll("\u0000", "").replace(NUL_ESCAPE, "$1").replaceAll("<", "\\u003c");

/**
 * A JSON `\u0000` escape: after an even number of backslashes, so the text
 * `\u0000` in a value (serialized `\\u0000`) is kept. Removing that too left a
 * dangling backslash that escaped the value's closing quote, so data could end
 * its own string early (security assessment 2026-12, injection-corpus.test.ts).
 */
const NUL_ESCAPE = /(?<!\\)((?:\\\\)*)\\u0000/g;

export const jsonForModel = (value: unknown) => forModel(JSON.stringify(value));

/** The first few validation problems as `path: message`, so the model can fix its input. */
export function issuesForModel(error: z.ZodError, limit = 3) {
  return error.issues
    .slice(0, limit)
    .map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`)
    .join("; ");
}

/** Parses a stored tool result, or null when it isn't JSON. */
export function parseStoredJson<T>(text: string | undefined): T | null {
  try {
    return JSON.parse(text ?? "null") as T | null;
  } catch {
    return null;
  }
}
