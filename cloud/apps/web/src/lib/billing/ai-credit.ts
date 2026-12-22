/**
 * AI credit: the provider cost of each model response, and an
 * organisation's usage against its plan's `creditCents` (a trial's total, or a
 * paid plan's month). Pure, with no server imports; the ledger is
 * `ai-credit-store.ts`, and plan enforcement refuses on it (`plan-enforcement.ts`).
 *
 * Cost is kept in integer micro-dollars (millionths of a US dollar). Cents are
 * too coarse: a short embedded answer costs a fraction of a cent, so rounding
 * each response to cents would misstate small turns by up to 100%. A
 * micro-dollar is below a single cache-read token on most models, so rounding
 * each response up to one costs at most $0.000001 a response, and integers
 * sum exactly in Postgres `bigint` (no floating-point drift in a month's total).
 */

import { isPricedModel, MODEL_PRICES, UNLISTED_MODEL_PRICE, type ModelPrice } from "./model-prices";

export const MICROS_PER_DOLLAR = 1_000_000;
export const MICROS_PER_CENT = 10_000;

type TokenCounts = {
  readonly input_tokens: number;
  readonly output_tokens: number;
  readonly cache_creation_input_tokens?: number | null;
  readonly cache_read_input_tokens?: number | null;
  readonly cache_creation?: {
    readonly ephemeral_5m_input_tokens: number;
    readonly ephemeral_1h_input_tokens: number;
  } | null;
};

/**
 * The Messages API's `usage`, as far as cost needs it. With `iterations`, each
 * entry is one billed sampling step (a declined model's hop, the fallback
 * model's reply, a compaction) with its own model; compaction steps are not in
 * the top-level counts.
 */
export type ResponseUsage = TokenCounts & {
  readonly iterations?: ReadonlyArray<
    TokenCounts & { readonly type: string; readonly model?: string | null }
  > | null;
  readonly inference_geo?: string | null;
};

/** One model response as the chat loop saw it. */
export type MeteredResponse = {
  /** The provider's message ID; a retried write of the same response is one row. */
  readonly id?: string;
  /** The model the request named. */
  readonly model: string;
  readonly usage: ResponseUsage;
};

export type ResponseTokens = {
  readonly input: number;
  readonly cacheWrite5m: number;
  readonly cacheWrite1h: number;
  readonly cacheRead: number;
  readonly output: number;
};

export type ResponseCost = {
  readonly costMicros: number;
  readonly tokens: ResponseTokens;
  /** Some tokens came from a model missing from the price table (priced at its highest rates). */
  readonly estimated: boolean;
};

/** Dollars per million tokens as micro-dollars per million tokens; exact for the listed prices. */
const perMTok = (dollars: number) => Math.round(dollars * MICROS_PER_DOLLAR);

function split(counts: TokenCounts): ResponseTokens {
  const breakdown = counts.cache_creation;
  const written =
    counts.cache_creation_input_tokens ??
    (breakdown ? breakdown.ephemeral_5m_input_tokens + breakdown.ephemeral_1h_input_tokens : 0);
  // Without a breakdown every write is the default 5-minute TTL, which is all the app asks for.
  const oneHour = Math.min(breakdown?.ephemeral_1h_input_tokens ?? 0, written);
  return {
    input: counts.input_tokens,
    cacheWrite5m: written - oneHour,
    cacheWrite1h: oneHour,
    cacheRead: counts.cache_read_input_tokens ?? 0,
    output: counts.output_tokens,
  };
}

/** Tokens × micro-dollars per million tokens: the cost before dividing by a million. */
function scaledCost(tokens: ResponseTokens, price: ModelPrice) {
  return (
    tokens.input * perMTok(price.inputPerMTok) +
    tokens.cacheWrite5m * perMTok(price.cacheWrite5mPerMTok) +
    tokens.cacheWrite1h * perMTok(price.cacheWrite1hPerMTok) +
    tokens.cacheRead * perMTok(price.cacheReadPerMTok) +
    tokens.output * perMTok(price.outputPerMTok)
  );
}

const add = (a: ResponseTokens, b: ResponseTokens): ResponseTokens => ({
  input: a.input + b.input,
  cacheWrite5m: a.cacheWrite5m + b.cacheWrite5m,
  cacheWrite1h: a.cacheWrite1h + b.cacheWrite1h,
  cacheRead: a.cacheRead + b.cacheRead,
  output: a.output + b.output,
});

const NO_TOKENS: ResponseTokens = {
  input: 0,
  cacheWrite5m: 0,
  cacheWrite1h: 0,
  cacheRead: 0,
  output: 0,
};

/**
 * What one model response cost, rounded up to a whole micro-dollar. `model`
 * is the model the request named; an iteration that names its own model (a
 * server-side fallback) is priced at that model's rates.
 */
export function responseCost(model: string, usage: ResponseUsage): ResponseCost {
  const parts =
    usage.iterations && usage.iterations.length > 0
      ? usage.iterations.map((part) => ({ model: part.model ?? model, tokens: split(part) }))
      : [{ model, tokens: split(usage) }];
  let scaled = 0;
  let tokens = NO_TOKENS;
  let estimated = false;
  for (const part of parts) {
    const listed = isPricedModel(part.model);
    if (!listed) estimated = true;
    scaled += scaledCost(
      part.tokens,
      listed ? MODEL_PRICES[part.model as keyof typeof MODEL_PRICES] : UNLISTED_MODEL_PRICE,
    );
    tokens = add(tokens, part.tokens);
  }
  // US-only inference costs 1.1x every category.
  const [numerator, denominator] =
    usage.inference_geo === "us"
      ? [scaled * 11, MICROS_PER_DOLLAR * 10]
      : [scaled, MICROS_PER_DOLLAR];
  return { costMicros: Math.ceil(numerator / denominator), tokens, estimated };
}

export type AiCreditStanding = {
  /**
   * Provider cost in the plan's window (all time on a trial, this UTC
   * calendar month on a paid plan), the app and embedded chat together.
   */
  readonly usedMicros: number;
  /** The same, rounded up to whole cents for display. */
  readonly usedCents: number;
  /** The plan's credit; null when the plan isn't metered against one. */
  readonly includedMicros: number | null;
  /** Credit left, never below zero; null without an allowance. */
  readonly remainingMicros: number | null;
  /** Used beyond the credit (what billing charges at cost + 25%); zero without an allowance. */
  readonly overMicros: number;
};

/** AI credit used against a plan's `creditCents`. */
export function aiCreditStanding(usedMicros: number, creditCents: number | null): AiCreditStanding {
  const includedMicros = creditCents === null ? null : creditCents * MICROS_PER_CENT;
  return {
    usedMicros,
    usedCents: Math.ceil(usedMicros / MICROS_PER_CENT),
    includedMicros,
    remainingMicros: includedMicros === null ? null : Math.max(includedMicros - usedMicros, 0),
    overMicros: includedMicros === null ? 0 : Math.max(usedMicros - includedMicros, 0),
  };
}
