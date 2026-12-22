/** Limits the server enforces and the browser shows; no server imports, so both can read them. */

/** Claude Opus 5.5's context window, which the context meter measures against. */
export const CONTEXT_WINDOW = 1_000_000;
/**
 * Older turns are summarized before a turn that starts past this: replies stay
 * sharper and each turn costs less than near the window's end.
 */
export const AUTO_COMPACT_TOKENS = 300_000;

/**
 * Models the app's own chats may run on, set per deployment with
 * `ANTHROPIC_ASSISTANT_MODEL`. Each takes the chat loop's betas, adaptive
 * thinking, compaction and the 1M window, and is in the AI credit price table
 * (`lib/billing/model-prices.ts`), so every response can be costed. The
 * embedded chat's models follow each permission set's tier instead.
 */
export const CLOUD_ASSISTANT_MODELS = ["claude-opus-5-5", "claude-sonnet-5-5"] as const;
export type CloudAssistantModel = (typeof CLOUD_ASSISTANT_MODELS)[number];
/** Published Q&A: tool-grounded answers at half Opus's token cost. */
export const PUBLISHED_ASSISTANT_MODEL: CloudAssistantModel = "claude-sonnet-5-5";
/** Draft onboarding and model changes keep the stronger model. */
export const DEFAULT_ASSISTANT_MODEL: CloudAssistantModel = "claude-opus-5-5";
