import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/** AI credit recorded per model response, and read back month to date. */

import { db } from "@/db";
import { assistantCreditEvents, organizationSubscriptions } from "@/db/schema";
import { readAiCredit, recordAssistantCredit } from "@/lib/billing/ai-credit-store";
import { PRICES_AS_OF } from "@/lib/billing/model-prices";
import { purgeIsolationRows, seedOrganisation, type SeededOrganisation } from "./fixtures";

let acme: SeededOrganisation;
let globex: SeededOrganisation;

const tokens = (counts: Record<string, number>) => ({
  input_tokens: 0,
  output_tokens: 0,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
  ...counts,
});

async function cleanUp() {
  const ids = [acme?.organizationId, globex?.organizationId].filter(Boolean) as string[];
  if (ids.length === 0) return;
  await db.delete(assistantCreditEvents).where(inArray(assistantCreditEvents.organizationId, ids));
  await db
    .delete(organizationSubscriptions)
    .where(inArray(organizationSubscriptions.organizationId, ids));
}

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("credit-acme");
  globex = await seedOrganisation("credit-globex");
  await cleanUp();
  // A plan assigned by hand: no Stripe subscription, so it stands as stored (decision 0014).
  await db
    .insert(organizationSubscriptions)
    .values({ organizationId: acme.organizationId, plan: "starter" });
});

afterAll(async () => {
  await cleanUp();
  await purgeIsolationRows();
});

describe("AI credit ledger", () => {
  it("records each response once and reads the organisation's month against its credit", async () => {
    const cloud = {
      organizationId: acme.organizationId,
      projectId: acme.production.id,
      surface: "draft" as const,
      operation: "reply" as const,
    };
    const november = new Date("2026-11-03T10:00:00Z");

    // Opus 5.5: 1,000 × $4 + 10,000 × $5 + 200,000 × $0.20 + 2,500 × $20 = 144,000 µ$.
    const reply = {
      id: "msg_credit_1",
      model: "claude-opus-5-5",
      usage: tokens({
        input_tokens: 1_000,
        cache_creation_input_tokens: 10_000,
        cache_read_input_tokens: 200_000,
        output_tokens: 2_500,
      }),
    };
    expect((await recordAssistantCredit(cloud, reply, november)).costMicros).toBe(144_000);
    // A retried write of the same response is the same row.
    await recordAssistantCredit(cloud, reply, november);

    // Embedded chat, same pool. Sonnet 5.5: 1,000 × $2.50 + 2,000 × $4 + 100 × $10 = 11,500 µ$.
    await recordAssistantCredit(
      { ...cloud, surface: "embed", tenantKey: "northwind" },
      {
        id: "msg_credit_2",
        model: "claude-sonnet-5-5",
        usage: {
          ...tokens({ cache_creation_input_tokens: 3_000, output_tokens: 100 }),
          cache_creation: { ephemeral_5m_input_tokens: 1_000, ephemeral_1h_input_tokens: 2_000 },
        },
      },
      new Date("2026-11-14T08:00:00Z"),
    );

    // A summary, priced from its compaction iteration: 50,000 × $4 + 4,000 × $20 = 280,000 µ$.
    await recordAssistantCredit(
      { ...cloud, operation: "compaction" },
      {
        id: "msg_credit_3",
        model: "claude-opus-5-5",
        usage: {
          ...tokens({}),
          iterations: [
            { type: "compaction", ...tokens({ input_tokens: 50_000, output_tokens: 4_000 }) },
          ],
        },
      },
      new Date("2026-11-14T09:00:00Z"),
    );

    // Outside the month, and another organisation's: none of these count.
    const outside = (id: string, at: string, organizationId = acme.organizationId) =>
      recordAssistantCredit(
        { ...cloud, organizationId },
        { id, model: "claude-opus-5-5", usage: tokens({ input_tokens: 250_000 }) },
        new Date(at),
      );
    await outside("msg_credit_oct", "2026-10-31T23:59:59.999Z");
    await outside("msg_credit_dec", "2026-12-01T00:00:00Z");
    await outside("msg_credit_globex", "2026-11-10T00:00:00Z", globex.organizationId);

    // 144,000 + 11,500 + 280,000 = 435,500 µ$ of Build's $25 (25,000,000 µ$).
    const standing = await readAiCredit(acme.organizationId, new Date("2026-11-14T12:00:00Z"));
    expect(standing).toEqual({
      usedMicros: 435_500,
      usedCents: 44,
      includedMicros: 25_000_000,
      remainingMicros: 24_564_500,
      overMicros: 0,
      plan: "starter",
      period: "month",
      from: new Date("2026-11-01T00:00:00Z"),
      until: new Date("2026-12-01T00:00:00Z"),
    });

    // Globex is on the trial: everything it ever used counts against $5 in total.
    expect(
      await readAiCredit(globex.organizationId, new Date("2026-11-14T12:00:00Z")),
    ).toMatchObject({
      usedMicros: 1_000_000,
      includedMicros: 5_000_000,
      remainingMicros: 4_000_000,
      period: "trial",
      from: null,
      until: null,
    });

    const [row] = await db
      .select()
      .from(assistantCreditEvents)
      .where(eq(assistantCreditEvents.responseId, "msg_credit_2"));
    expect(row).toMatchObject({
      surface: "embed",
      tenantKey: "northwind",
      cacheWrite5mTokens: 1_000,
      cacheWrite1hTokens: 2_000,
      costMicros: 11_500,
      pricesAsOf: PRICES_AS_OF,
      estimated: false,
    });
  });
});
