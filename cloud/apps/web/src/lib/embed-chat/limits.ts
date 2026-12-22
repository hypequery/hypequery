import type { EmbedUsageLimit } from "@hypequery/embed/internal/protocol";

/**
 * Which embedded chat limit refused a message, sent as `error.limit`
 * beside `HQ_CLOUD_EMBED_USAGE_LIMIT`. The embed protocol owns the values, so
 * the SDK's `usageLimit` event and this handler can't disagree.
 */
export type { EmbedUsageLimit };

/**
 * What the end user is shown. A tenant is the end user's organisation; the
 * customer's isn't named. The app no longer sends `organization-tokens`
 * (the organisation's plan limits embedded chat through AI credit, refused as
 * `EMBED_CHAT_UNAVAILABLE`); the value stays in the protocol for older SDKs.
 */
export const EMBED_USAGE_LIMIT_MESSAGES: Readonly<Record<EmbedUsageLimit, string>> = {
  "user-messages": "You've reached today's message limit. Try again tomorrow.",
  "tenant-messages": "Your organisation has reached today's message limit. Try again tomorrow.",
  "tenant-tokens": "Your organisation has reached this month's assistant limit.",
  "organization-tokens": "The assistant has reached this month's usage limit.",
};

/**
 * What an end user is told when the provider's plan refuses the turn (AI
 * credit used up): the same as an unconfigured assistant, so nothing of
 * the provider's billing reaches their customers. The provider sees why in
 * the app, where their own chats are refused with `HQ_CLOUD_PLAN_AI_CREDIT_EXHAUSTED`.
 */
export const EMBED_CHAT_UNAVAILABLE = {
  status: 503,
  code: "HQ_CLOUD_EMBED_CHAT_UNAVAILABLE",
  message: "The assistant isn't available right now.",
} as const;

/**
 * A tenant's monthly embedded chat tokens when its project sets none in
 * Customer access: about a thousand typical turns, so one tenant can't
 * spend the organisation's AI credit on its own.
 */
export const DEFAULT_TENANT_TOKENS_PER_MONTH = 10_000_000;

/** The highest per-tenant monthly token allowance Customer access accepts. */
export const MAX_TENANT_TOKENS_PER_MONTH = 1_000_000_000;

/** This month's (UTC) weighted tokens, for one tenant and for its whole organization. */
export type EmbedChatTokenTotals = {
  readonly tenantTokens: number;
  readonly organizationTokens: number;
};

/**
 * The provider's own cap on each of their customers (Customer access).
 * The organisation as a whole has no token cap: its plan's AI credit, shared
 * with the app's chat, is its only assistant allowance (0014 §7, amended 2026-11-20).
 */
export type EmbedChatTokenCaps = { readonly tenantTokensPerMonth: number };

/**
 * How far this month's usage is past the tenant's cap, in tokens: negative
 * while it has room, zero or more once it is used up.
 */
export function tokenOverage(totals: EmbedChatTokenTotals, caps: EmbedChatTokenCaps) {
  return totals.tenantTokens - caps.tenantTokensPerMonth;
}

/** The token cap that refuses a new message, or null. */
export function tokenLimitReached(
  totals: EmbedChatTokenTotals,
  caps: EmbedChatTokenCaps,
): EmbedUsageLimit | null {
  return totals.tenantTokens >= caps.tenantTokensPerMonth ? "tenant-tokens" : null;
}

/** Seconds until the limit's UTC day or month starts again. */
export function retryAfterSeconds(limit: EmbedUsageLimit, now: Date) {
  const next =
    limit === "user-messages" || limit === "tenant-messages"
      ? Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)
      : Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
  return Math.max(1, Math.ceil((next - now.getTime()) / 1_000));
}

/** The first day (UTC) of `now`'s month, as a date string. */
export function utcMonthStartDay(now: Date) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString().slice(0, 10);
}
