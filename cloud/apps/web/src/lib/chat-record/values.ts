import { createHash } from "node:crypto";

import { redactCredentials } from "@/lib/privacy/redact-credentials";
import { MAX_EVENT_BYTES, MAX_RECORDED_STRING } from "./model";

/** A short, stable hash of some text: enough to tell two prompts apart, not to recover either. */
export function shortHash(text: string) {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

/** A hash of a JSON value with its keys sorted, so the same value always hashes the same. */
export function jsonHash(value: unknown) {
  return shortHash(stableJson(value));
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, entry]) => `${JSON.stringify(key)}:${stableJson(entry)}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

const cut = (text: string, max = MAX_RECORDED_STRING) =>
  text.length > max ? `${text.slice(0, max)}… (${text.length - max} more characters)` : text;

/**
 * A value as the record keeps it: every string redacted (the secret formats and
 * the ClickHouse ones, as `check_join` errors are) and cut, NUL removed (the
 * record is JSON in Postgres), arrays and depth bounded. Tool inputs and
 * refusal messages go through this before they are written.
 */
export function recordedValue(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return cut(redactCredentials(value.replaceAll("\u0000", "")));
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  if (typeof value === "boolean" || value === null) return value;
  if (value === undefined) return undefined;
  if (depth >= 8) return "[nested too deep]";
  if (Array.isArray(value)) {
    const shown = value.slice(0, 200).map((entry) => recordedValue(entry, depth + 1));
    return value.length > 200 ? [...shown, `… ${value.length - 200} more`] : shown;
  }
  if (typeof value === "object")
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .slice(0, 200)
        .map(([key, entry]) => [cut(key, 200), recordedValue(entry, depth + 1)]),
    );
  return String(value);
}

/** The body's size as stored. */
export const bodyBytes = (body: unknown) => Buffer.byteLength(JSON.stringify(body) ?? "", "utf8");

/**
 * A body within MAX_EVENT_BYTES: strings are cut harder until it fits, then,
 * failing that, only its scalar fields are kept.
 */
export function boundedBody(body: Record<string, unknown>): Record<string, unknown> {
  if (bodyBytes(body) <= MAX_EVENT_BYTES) return body;
  for (const max of [1_000, 200]) {
    const shorter = shorten(body, max) as Record<string, unknown>;
    if (bodyBytes(shorter) <= MAX_EVENT_BYTES) return { ...shorter, cut: true };
  }
  return {
    ...Object.fromEntries(
      Object.entries(body).filter(([, entry]) => typeof entry !== "object" || entry === null),
    ),
    cut: true,
  };
}

function shorten(value: unknown, max: number): unknown {
  if (typeof value === "string") return cut(value, max);
  if (Array.isArray(value)) return value.slice(0, 50).map((entry) => shorten(entry, max));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, entry]) => [
        key,
        shorten(entry, max),
      ]),
    );
  return value;
}
