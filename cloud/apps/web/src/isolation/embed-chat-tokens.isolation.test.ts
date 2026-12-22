import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Embedded chat token metering and caps against a real Postgres. Every
 * model response's tokens are counted per tenant; a tenant at its monthly
 * token cap, or its daily message limit, is refused with the documented error
 * while another tenant keeps chatting; an organization whose plan's AI credit
 * is used up is refused with the generic unavailable message without
 * touching another organization (there is no organization token cap); and
 * one organization's embedded chat usage never shows in another's.
 */

import { handleThreadsRequest } from "@/lib/embed-chat/handler";
import { threadAccessKey } from "@/lib/embed-chat/thread-access";
import { createThread } from "@/lib/embed-chat/store";
import {
  addChatTokens,
  readChatUsage,
  reserveMessage,
  tenantMessagesToday,
} from "@/lib/embed-chat/usage-store";
import { recordAssistantCredit } from "@/lib/billing/ai-credit-store";
import { assistantCreditEvents } from "@/db/schema";
import { db } from "@/db";
import { eq } from "drizzle-orm";
import { saveTenantLimits } from "@/lib/embed-settings/tenant-limits";
import { getOrganizationEmbedChatUsage } from "@/lib/usage-metering/store";
import { projectProtocolTarget } from "@/lib/projects/protocol-target";
import {
  contract,
  purgeIsolationRows,
  seedOrganisation,
  type SeededOrganisation,
} from "./fixtures";

let acme: SeededOrganisation;
let globex: SeededOrganisation;

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("chat-tokens");
  globex = await seedOrganisation("chat-tokens-other");
});

afterAll(async () => {
  await purgeIsolationRows();
  vi.restoreAllMocks();
});

const TARGET = projectProtocolTarget("analytics");
const USAGE = {
  input_tokens: 400,
  output_tokens: 100,
  cache_creation_input_tokens: 200,
  cache_read_input_tokens: 3_000,
};
/** 400 + 100 + 200 + 3,000 / 10. */
const COUNTED = 1_000;

function client() {
  const stream = vi.fn(() => ({
    async *[Symbol.asyncIterator]() {
      yield { type: "content_block_delta", delta: { type: "text_delta", text: "Hello" } };
    },
    finalMessage: async () => ({
      stop_reason: "end_turn",
      content: [{ type: "text", text: "Hello" }],
      usage: USAGE,
    }),
  }));
  return { client: { beta: { messages: { stream } } } as never, stream };
}

/** One message through the real handler and store, as an end user of `tenantKey`. */
async function send(
  organisation: SeededOrganisation,
  tenantKey: string,
  options: { subject?: string; limits?: Record<string, number> } = {},
) {
  const subject = options.subject ?? "user-17";
  const owner = {
    projectId: organisation.production.id,
    tenantKey,
    subject,
    accessKey: threadAccessKey("ps-1", []),
  };
  const thread = await createThread(owner, "Chat");
  const { client: fake, stream } = client();
  const response = await handleThreadsRequest(
    new Request("https://acme.hypequery.app/embed/threads", {
      method: "POST",
      body: JSON.stringify({ text: "How are we doing?" }),
    }),
    TARGET,
    [thread.id, "messages"],
    {
      authenticate: async () =>
        ({
          ok: true,
          credential: { credentialId: "cred-1", projectId: organisation.production.id },
          principal: { subject: `embed:cred-1:${subject}`, roles: [], scopes: [] },
          subject,
          tenantId: tenantKey,
          permissionSet: { id: "ps-1", datasets: {} },
          constraints: [],
        }) as never,
      readPermissionSet: async () => ({
        modelTier: "standard",
        limits: { messagesPerUserPerDay: 50, messagesPerTenantPerDay: 1_000, ...options.limits },
      }),
      readContract: async () => ({ deployment: contract("orders") }) as never,
      client: fake,
      runQuery: async () => Response.json({ data: [] }),
      analysesStore: { readAnalysis: async () => null } as never,
    },
  );
  const body =
    response.status === 200
      ? (await response.text())
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as { type: string })
      : ((await response.json()) as { error: { code: string; limit: string; message: string } });
  return { response, body, stream };
}

describe("embedded chat token metering (real Postgres)", () => {
  it("counts each response's tokens per tenant and shows them only to its organization", async () => {
    const first = await send(acme, "metered");
    expect(first.response.status).toBe(200);
    expect(first.body).toContainEqual({ type: "done" });
    await send(acme, "metered", { subject: "user-18" });
    await send(globex, "metered");

    const tenant = { projectId: acme.production.id, tenantKey: "metered" };
    expect(await readChatUsage(tenant)).toMatchObject({
      organizationId: acme.organizationId,
      tenantTokens: 2 * COUNTED,
    });
    expect(await tenantMessagesToday(tenant)).toBe(2);

    const acmeUsage = await getOrganizationEmbedChatUsage(acme.organizationId);
    const metered = acmeUsage.tenants.find((row) => row.tenantKey === "metered");
    expect(metered).toMatchObject({
      projectId: acme.production.id,
      messages: 2n,
      inputTokens: 2n * 3_600n,
      outputTokens: 200n,
      countedTokens: BigInt(2 * COUNTED),
      projectName: "analytics",
    });
    // The same tenant key in another organization is never mixed in.
    expect(acmeUsage.tenants.every((row) => row.projectId !== globex.production.id)).toBe(true);
    const globexUsage = await getOrganizationEmbedChatUsage(globex.organizationId);
    expect(globexUsage.tenants).toHaveLength(1);
    expect(globexUsage.tenants[0]).toMatchObject({
      projectId: globex.production.id,
      countedTokens: BigInt(COUNTED),
    });
    expect(globexUsage.current.countedTokens).toBe(BigInt(COUNTED));
  });

  /** The project's per-tenant chat allowance, as Customer access sets it. */
  const chatAllowance = (organisation: typeof acme, chatTokensPerMonth: number | null) =>
    saveTenantLimits(
      organisation.production.id,
      { requestsPerMinute: null, dailyExecutions: null, chatTokensPerMonth },
      organisation.ownerId,
    );

  it("refuses a tenant at its monthly token cap while another tenant keeps chatting", async () => {
    // Each tenant in the project gets its own 1,500.
    await chatAllowance(acme, 1_500);
    const limits = {};
    expect((await send(acme, "capped", { limits })).response.status).toBe(200);
    // 1,000 counted: still room, and the next turn may run past the cap.
    expect((await send(acme, "capped", { limits })).response.status).toBe(200);

    const refused = await send(acme, "capped", { limits, subject: "someone-else" });
    expect(refused.response.status).toBe(429);
    expect(refused.response.headers.get("retry-after")).not.toBeNull();
    expect(refused.body).toEqual({
      error: {
        code: "HQ_CLOUD_EMBED_USAGE_LIMIT",
        message: "Your organisation has reached this month's assistant limit.",
        limit: "tenant-tokens",
      },
    });
    expect(refused.stream).not.toHaveBeenCalled();
    // A refused message is not reserved.
    expect(await tenantMessagesToday({ projectId: acme.production.id, tenantKey: "capped" })).toBe(
      2,
    );

    const other = await send(acme, "uncapped", { limits });
    expect(other.response.status).toBe(200);
    expect(other.body).toContainEqual({ type: "done" });
    // Globex's project keeps the default.
    expect((await send(globex, "capped", { limits })).response.status).toBe(200);
    await chatAllowance(acme, null);
  });

  it("enforces messagesPerTenantPerDay across the tenant's end users, atomically", async () => {
    const owner = (subject: string, tenantKey = "busy") => ({
      projectId: acme.production.id,
      tenantKey,
      subject,
    });
    const limits = { messagesPerUserPerDay: 50, messagesPerTenantPerDay: 4 };
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        reserveMessage(owner(`user-${index}`), acme.organizationId, limits),
      ),
    );
    expect(results.filter((refused) => refused === null)).toHaveLength(4);
    expect(results.filter((refused) => refused === "tenant-messages")).toHaveLength(6);
    expect(await tenantMessagesToday({ projectId: acme.production.id, tenantKey: "busy" })).toBe(4);
    // Another tenant has its own day.
    expect(await reserveMessage(owner("user-0", "quiet"), acme.organizationId, limits)).toBeNull();

    // Through the handler: the documented error, and the other tenant keeps chatting.
    const refused = await send(acme, "busy", { limits });
    expect(refused.response.status).toBe(429);
    expect(refused.body).toMatchObject({
      error: { code: "HQ_CLOUD_EMBED_USAGE_LIMIT", limit: "tenant-messages" },
    });
    expect((await send(acme, "quiet", { limits })).response.status).toBe(200);
  });

  it("refuses an organization's end users generically once its trial AI credit is used up, and no other organization", async () => {
    // Far past the old 100M-token organization cap: no longer a limit on its own.
    await addChatTokens(
      { projectId: globex.production.id, tenantKey: "whale" },
      globex.organizationId,
      {
        input_tokens: 200_000_000,
        output_tokens: 0,
        cache_creation_input_tokens: null,
        cache_read_input_tokens: null,
      },
    );
    await chatAllowance(globex, 1_000_000_000);
    expect((await send(globex, "minnow")).response.status).toBe(200);

    // $5 of provider cost, the trial's whole AI credit: 1,250,000 Opus 5.5 input tokens at $4/M.
    await recordAssistantCredit(
      { organizationId: globex.organizationId, surface: "published", operation: "reply" },
      {
        id: "msg_trial_spent",
        model: "claude-opus-5-5",
        usage: { input_tokens: 1_250_000, output_tokens: 0 },
      },
    );
    const refused = await send(globex, "minnow");
    expect(refused.response.status).toBe(503);
    expect(refused.body).toEqual({
      error: {
        code: "HQ_CLOUD_EMBED_CHAT_UNAVAILABLE",
        message: "The assistant isn't available right now.",
      },
    });
    expect(refused.stream).not.toHaveBeenCalled();
    // Acme's credit is its own; its tenants keep chatting.
    expect((await send(acme, "minnow")).response.status).toBe(200);
    await db
      .delete(assistantCreditEvents)
      .where(eq(assistantCreditEvents.organizationId, globex.organizationId));
    await chatAllowance(globex, null);
  });

  it("starts each tenant's tokens again next month", async () => {
    const tenant = { projectId: acme.production.id, tenantKey: "monthly" };
    const now = new Date();
    const nextMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 2));
    await addChatTokens(tenant, acme.organizationId, USAGE, now);
    expect((await readChatUsage(tenant, now))!.tenantTokens).toBe(COUNTED);
    const later = await addChatTokens(tenant, acme.organizationId, USAGE, nextMonth);
    expect(later.tenantTokens).toBe(COUNTED);
    expect((await readChatUsage(tenant, nextMonth))!.tenantTokens).toBe(COUNTED);
  });
});
