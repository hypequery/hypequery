import { describe, expect, it } from "vitest";

import { CLOUD_ASSISTANT_MODELS } from "@/lib/assistant/limits";
import { EMBED_CHAT_MODELS } from "@/lib/embed-chat/loop";
import { aiCreditStanding, responseCost } from "./ai-credit";
import { isPricedModel, MODEL_PRICES, PRICES_AS_OF, UNLISTED_MODEL_PRICE } from "./model-prices";
import { PLAN_CATALOG } from "./plan-catalog";

const usage = (counts: Partial<Parameters<typeof responseCost>[1]>) => ({
  input_tokens: 0,
  output_tokens: 0,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
  ...counts,
});

describe("model prices", () => {
  it("prices every model the app and the embedded chat ask for", () => {
    for (const model of [...CLOUD_ASSISTANT_MODELS, ...Object.values(EMBED_CHAT_MODELS)])
      expect(isPricedModel(model), model).toBe(true);
    expect(PRICES_AS_OF).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("matches the published 2026-11-14 prices, cache writes at 1.25x and 2x of input", () => {
    expect(MODEL_PRICES["claude-opus-5-5"]).toMatchObject({
      inputPerMTok: 4,
      cacheWrite5mPerMTok: 5,
      cacheWrite1hPerMTok: 8,
      cacheReadPerMTok: 0.2,
      outputPerMTok: 20,
    });
    expect(MODEL_PRICES["claude-sonnet-5-5"]).toMatchObject({
      inputPerMTok: 2,
      cacheReadPerMTok: 0.1,
      outputPerMTok: 10,
    });
    for (const price of Object.values(MODEL_PRICES)) {
      expect(price.cacheWrite5mPerMTok).toBeCloseTo(price.inputPerMTok * 1.25);
      expect(price.cacheWrite1hPerMTok).toBeCloseTo(price.inputPerMTok * 2);
    }
    // An unlisted model is never metered below any listed one.
    expect(UNLISTED_MODEL_PRICE).toMatchObject({
      inputPerMTok: 5,
      cacheReadPerMTok: 0.5,
      outputPerMTok: 25,
    });
  });
});

describe("responseCost, in micro-dollars", () => {
  it("prices input, 5-minute cache writes, cache reads and output (hand-computed)", () => {
    // Opus 5.5: 1,000 × $4 + 10,000 × $5 + 200,000 × $0.20 + 2,500 × $20, per million.
    // = 4,000 + 50,000 + 40,000 + 50,000 = 144,000 µ$ = $0.144
    expect(
      responseCost(
        "claude-opus-5-5",
        usage({
          input_tokens: 1_000,
          cache_creation_input_tokens: 10_000,
          cache_read_input_tokens: 200_000,
          output_tokens: 2_500,
        }),
      ),
    ).toEqual({
      costMicros: 144_000,
      tokens: {
        input: 1_000,
        cacheWrite5m: 10_000,
        cacheWrite1h: 0,
        cacheRead: 200_000,
        output: 2_500,
      },
      estimated: false,
    });
  });

  it("prices 1-hour cache writes from the TTL breakdown", () => {
    // Sonnet 5.5: 1,000 × $2.50 + 2,000 × $4 + 100 × $10 = 2,500 + 8,000 + 1,000 = 11,500 µ$
    const cost = responseCost(
      "claude-sonnet-5-5",
      usage({
        cache_creation_input_tokens: 3_000,
        cache_creation: { ephemeral_5m_input_tokens: 1_000, ephemeral_1h_input_tokens: 2_000 },
        output_tokens: 100,
      }),
    );
    expect(cost.costMicros).toBe(11_500);
    expect(cost.tokens).toMatchObject({ cacheWrite5m: 1_000, cacheWrite1h: 2_000 });
  });

  it("rounds each response up to a whole micro-dollar", () => {
    // Sonnet 5.5: 1 × $2 + 7 × $0.10 = 2.7 µ$ → 3
    expect(
      responseCost("claude-sonnet-5-5", usage({ input_tokens: 1, cache_read_input_tokens: 7 }))
        .costMicros,
    ).toBe(3);
    expect(responseCost("claude-sonnet-5-5", usage({})).costMicros).toBe(0);
  });

  it("prices a server-side fallback's hops at each hop's own model", () => {
    // Opus 5.5 declined after 500 input tokens; Opus 4.8 answered with 500 in, 1,000 out:
    // 500 × $4 + 500 × $5 + 1,000 × $25 = 2,000 + 2,500 + 25,000 = 29,500 µ$
    const cost = responseCost(
      "claude-opus-5-5",
      usage({
        input_tokens: 1_000,
        output_tokens: 1_000,
        iterations: [
          { type: "message", model: null, ...usage({ input_tokens: 500 }) },
          {
            type: "fallback_message",
            model: "claude-opus-4-8",
            ...usage({ input_tokens: 500, output_tokens: 1_000 }),
          },
        ],
      }),
    );
    expect(cost.costMicros).toBe(29_500);
    expect(cost.tokens).toMatchObject({ input: 1_000, output: 1_000 });
  });

  it("prices a compaction from its iteration, which the top-level counts leave out", () => {
    // Opus 5.5: 50,000 × $4 + 4,000 × $20 = 200,000 + 80,000 = 280,000 µ$
    expect(
      responseCost(
        "claude-opus-5-5",
        usage({
          iterations: [
            { type: "compaction", ...usage({ input_tokens: 50_000, output_tokens: 4_000 }) },
          ],
        }),
      ).costMicros,
    ).toBe(280_000);
  });

  it("prices an unlisted model at the table's highest rates and marks it estimated", () => {
    // 1,000 × $5 + 1,000 × $25 = 30,000 µ$
    expect(
      responseCost(
        "claude-opus-5-5",
        usage({
          iterations: [
            {
              type: "fallback_message",
              model: "claude-unreleased-9",
              ...usage({ input_tokens: 1_000, output_tokens: 1_000 }),
            },
          ],
        }),
      ),
    ).toMatchObject({ costMicros: 30_000, estimated: true });
  });

  it("adds 10% for US-only inference", () => {
    // 1,000 × $4 × 1.1 = 4,400 µ$
    expect(
      responseCost("claude-opus-5-5", { ...usage({ input_tokens: 1_000 }), inference_geo: "us" })
        .costMicros,
    ).toBe(4_400);
  });
});

describe("aiCreditStanding", () => {
  const build = PLAN_CATALOG.starter.assistant.creditCents; // 2,500 = $25

  it("compares the month's cost with the plan's credit", () => {
    expect(aiCreditStanding(24_999_999, build)).toEqual({
      usedMicros: 24_999_999,
      usedCents: 2_500,
      includedMicros: 25_000_000,
      remainingMicros: 1,
      overMicros: 0,
    });
    // $25.144 on a $25 credit: $0.144 over, shown as 2,515 cents.
    expect(aiCreditStanding(25_144_000, build)).toEqual({
      usedMicros: 25_144_000,
      usedCents: 2_515,
      includedMicros: 25_000_000,
      remainingMicros: 0,
      overMicros: 144_000,
    });
  });

  it("measures the trial's $5 total like any credit", () => {
    const trial = PLAN_CATALOG.beta.assistant.creditCents; // 500 = $5
    expect(aiCreditStanding(5_000_000, trial)).toEqual({
      usedMicros: 5_000_000,
      usedCents: 500,
      includedMicros: 5_000_000,
      remainingMicros: 0,
      overMicros: 0,
    });
  });

  it("has no allowance without a credit", () => {
    expect(aiCreditStanding(144_000, null)).toEqual({
      usedMicros: 144_000,
      usedCents: 15,
      includedMicros: null,
      remainingMicros: null,
      overMicros: 0,
    });
  });
});
