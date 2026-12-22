/**
 * Provider-written context notes (decision 0024): the all-customers
 * note on the project and the note on a customer (tenant). Every write goes
 * through `sanitizeContextNote`, the one seam that decides what is stored.
 */

import { redactSecrets } from "@/lib/privacy/redact-secrets";

/**
 * The cap, in characters (Unicode code points, so an emoji counts once and a
 * counter in the editor can match it exactly), measured after sanitising.
 * At most 2048 characters is under 8 KB of UTF-8 per note.
 */
export const MAX_CONTEXT_NOTE_CHARACTERS = 2048;

export type ContextNoteResult =
  | {
      readonly ok: true;
      /** The text to store; null means no note. */
      readonly note: string | null;
      /** The kinds of credential replaced in it (`redactSecrets`), for the editor to say so. */
      readonly redacted: readonly string[];
    }
  | { readonly ok: false; readonly reason: "too_long" | "not_text" };

// C0 controls except newline (tab becomes a space first), DEL, C1 controls, and
// invisible format characters that can hide or reorder text: zero-width and
// bidi marks and overrides, the BOM, and the interlinear annotation marks.
const CONTROL =
  /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\uFFF9-\uFFFB]/gu;

/**
 * Turns what a provider typed into the note to store: line breaks become
 * `\n` (and the Unicode ones too), tabs become spaces, control and invisible
 * characters are removed, and the result is trimmed. Empty means no note
 * (`null`). Longer than the cap is refused, never silently cut.
 *
 * Recognised credentials (`redactSecrets`) are replaced after stripping
 * and before the cap, so a pasted key or token never reaches the model or the
 * database.
 */
export function sanitizeContextNote(input: unknown): ContextNoteResult {
  if (input === null || input === undefined) return { ok: true, note: null, redacted: [] };
  if (typeof input !== "string") return { ok: false, reason: "not_text" };
  const stripped = input
    .replace(/\r\n?|\u0085|\u2028|\u2029/g, "\n")
    .replace(/\t/g, " ")
    .replace(CONTROL, "")
    .trim();
  const { text: note, kinds: redacted } = redactSecrets(stripped);
  if (note === "") return { ok: true, note: null, redacted };
  if ([...note].length > MAX_CONTEXT_NOTE_CHARACTERS) return { ok: false, reason: "too_long" };
  return { ok: true, note, redacted };
}

/** The length the editor counts against the cap: code points of the stored text. */
export function noteLength(text: string): number {
  const result = sanitizeContextNote(text);
  if (result.ok) return result.note ? [...result.note].length : 0;
  return [...text.trim()].length;
}
