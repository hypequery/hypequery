/**
 * Model-provider prices for AI credit (decision 0014 §7): what
 * hypequery pays Anthropic per token, in US dollars per million tokens, as
 * published. AI credit is this cost; usage beyond a plan's credit is billed at
 * cost + 25% (Stripe), never here. No server imports, so Settings ›
 * Billing can read it.
 *
 * Source: https://platform.claude.com/docs/en/about-claude/pricing
 * ("Model pricing"), read 2026-11-14. Standard (global) inference; US-only
 * inference (`inference_geo: "us"`) costs 1.1x every category. Fast mode and
 * batch prices are not listed: the app uses neither.
 *
 * When Anthropic changes a price, add the new figures, change `PRICES_AS_OF`
 * and say so in the session log: each ledger row records the version it was
 * priced with, so earlier rows keep their cost.
 */

export const PRICES_AS_OF = "2026-11-14";
export const PRICES_SOURCE = "https://platform.claude.com/docs/en/about-claude/pricing";

export type ModelPrice = {
  readonly label: string;
  /** Uncached input (`input_tokens`). */
  readonly inputPerMTok: number;
  /** Cache writes with the default 5-minute TTL. */
  readonly cacheWrite5mPerMTok: number;
  readonly cacheWrite1hPerMTok: number;
  /** Cache hits and refreshes (`cache_read_input_tokens`). */
  readonly cacheReadPerMTok: number;
  /** Output, thinking included. */
  readonly outputPerMTok: number;
};

/**
 * Every model the app asks for, and every model a server-side fallback
 * (`fallbacks: "default"`) may answer with: Opus 5.5 falls back to Opus 5 or
 * Opus 4.8, Sonnet 5.5 to Sonnet 5. A test checks the requested models are
 * all here.
 */
export const MODEL_PRICES = Object.freeze({
  "claude-opus-5-5": Object.freeze({
    label: "Claude Opus 5.5",
    inputPerMTok: 4,
    cacheWrite5mPerMTok: 5,
    cacheWrite1hPerMTok: 8,
    cacheReadPerMTok: 0.2,
    outputPerMTok: 20,
  }),
  "claude-sonnet-5-5": Object.freeze({
    label: "Claude Sonnet 5.5",
    inputPerMTok: 2,
    cacheWrite5mPerMTok: 2.5,
    cacheWrite1hPerMTok: 4,
    cacheReadPerMTok: 0.1,
    outputPerMTok: 10,
  }),
  "claude-opus-5": Object.freeze({
    label: "Claude Opus 5",
    inputPerMTok: 5,
    cacheWrite5mPerMTok: 6.25,
    cacheWrite1hPerMTok: 10,
    cacheReadPerMTok: 0.5,
    outputPerMTok: 25,
  }),
  "claude-opus-4-8": Object.freeze({
    label: "Claude Opus 4.8",
    inputPerMTok: 5,
    cacheWrite5mPerMTok: 6.25,
    cacheWrite1hPerMTok: 10,
    cacheReadPerMTok: 0.5,
    outputPerMTok: 25,
  }),
  "claude-sonnet-5": Object.freeze({
    label: "Claude Sonnet 5",
    inputPerMTok: 2,
    cacheWrite5mPerMTok: 2.5,
    cacheWrite1hPerMTok: 4,
    cacheReadPerMTok: 0.2,
    outputPerMTok: 10,
  }),
} satisfies Record<string, ModelPrice>);

export type PricedModel = keyof typeof MODEL_PRICES;

export function isPricedModel(model: unknown): model is PricedModel {
  return typeof model === "string" && Object.hasOwn(MODEL_PRICES, model);
}

/**
 * What a response from a model missing from the table is charged at: the
 * highest price in each category, so a new fallback model is never metered
 * below cost. Such rows are marked estimated in the ledger.
 */
export const UNLISTED_MODEL_PRICE: ModelPrice = Object.freeze(
  Object.values(MODEL_PRICES).reduce<ModelPrice>(
    (highest, price) => ({
      label: "Unlisted model",
      inputPerMTok: Math.max(highest.inputPerMTok, price.inputPerMTok),
      cacheWrite5mPerMTok: Math.max(highest.cacheWrite5mPerMTok, price.cacheWrite5mPerMTok),
      cacheWrite1hPerMTok: Math.max(highest.cacheWrite1hPerMTok, price.cacheWrite1hPerMTok),
      cacheReadPerMTok: Math.max(highest.cacheReadPerMTok, price.cacheReadPerMTok),
      outputPerMTok: Math.max(highest.outputPerMTok, price.outputPerMTok),
    }),
    {
      label: "Unlisted model",
      inputPerMTok: 0,
      cacheWrite5mPerMTok: 0,
      cacheWrite1hPerMTok: 0,
      cacheReadPerMTok: 0,
      outputPerMTok: 0,
    },
  ),
);
