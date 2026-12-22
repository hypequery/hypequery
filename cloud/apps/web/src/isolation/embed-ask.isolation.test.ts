import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * MCP's `ask` against a real Postgres, beside the embed's thread cases
 * (`embed-threads.isolation.test.ts`). An ask is one message against the end
 * user's and the tenant's daily limits, refused with the embed's own limit
 * before the model runs, and it stores no thread: no rows outlive the call.
 */

// The catalog needs a published release; these cases are about limits and storage.
vi.mock("@/lib/embed-chat/catalog", () => ({
  embedChatCatalog: vi.fn(() => ({ datasets: [] })),
  datasetEndpointPath: vi.fn(() => null),
}));

import { db } from "@/db";
import { embedThreads } from "@/db/schema";
import { askEmbeddedAssistant, type AskDependencies } from "@/lib/embed-chat/ask";
import { listThreads } from "@/lib/embed-chat/store";
import { messagesToday } from "@/lib/embed-chat/usage-store";
import { threadAccessKey } from "@/lib/embed-chat/thread-access";
import { projectProtocolTarget } from "@/lib/projects/protocol-target";
import { purgeIsolationRows, seedOrganisation, type SeededOrganisation } from "./fixtures";

let acme: SeededOrganisation;

function fakeClient() {
  const stream = vi.fn(() => ({
    async *[Symbol.asyncIterator]() {
      yield { type: "content_block_delta", delta: { type: "text_delta", text: "DHL leads." } };
    },
    finalMessage: async () => ({
      stop_reason: "end_turn",
      content: [{ type: "text", text: "DHL leads." }],
      usage: { input_tokens: 100, output_tokens: 20 },
    }),
  }));
  return { client: { beta: { messages: { stream } } } as never, stream };
}

function asker(limits: { messagesPerUserPerDay?: number; messagesPerTenantPerDay?: number }) {
  const { client, stream } = fakeClient();
  const dependencies: AskDependencies = {
    client,
    readPermissionSet: async () => ({ modelTier: "standard", limits }),
    readCustomerContext: async () => ({ allCustomers: null, customer: null }),
    checkAiCredit: async () => null,
    meter: () => async () => undefined,
    assistantLog: { write: async () => undefined },
  };
  const ask = (subject: string, tenantKey = "northwind") =>
    askEmbeddedAssistant(
      {
        endUser: {
          projectId: acme.production.id,
          credentialId: "credential-1",
          tenantKey,
          subject,
          principal: { subject, roles: [], scopes: [] },
          permissionSetId: "ps-full",
          permission: {},
          constraints: [],
        },
        snapshot: { deployment: { datasets: [] } } as never,
        question: "Which carriers ship the most?",
        request: new Request("https://acme.hypequery.app/mcp", { method: "POST" }),
        target: projectProtocolTarget("acme"),
      },
      dependencies,
    );
  return { ask, stream };
}

const owner = (subject: string, tenantKey = "northwind") => ({
  projectId: acme.production.id,
  tenantKey,
  subject,
});

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("acme");
});

afterAll(async () => {
  await purgeIsolationRows();
});

describe("MCP ask (real Postgres)", () => {
  it("counts one message and stores no thread", async () => {
    const { ask } = asker({});
    const answered = await ask("dana");
    expect(answered).toEqual({ ok: true, text: "DHL leads.", answers: [] });
    expect(await messagesToday(owner("dana"))).toBe(1);
    expect(
      await listThreads({ ...owner("dana"), accessKey: threadAccessKey("ps-full", []) }),
    ).toEqual([]);
    const stored = await db
      .select({ id: embedThreads.id })
      .from(embedThreads)
      .where(
        and(eq(embedThreads.projectId, acme.production.id), eq(embedThreads.ownerSubject, "dana")),
      );
    expect(stored).toEqual([]);
  });

  it("refuses with the embed's limit once the end user's messages are spent, before the model runs", async () => {
    const { ask, stream } = asker({ messagesPerUserPerDay: 1 });
    expect((await ask("erin")).ok).toBe(true);
    expect(await ask("erin")).toEqual({
      ok: false,
      refusal: "usage-limit",
      limit: "user-messages",
    });
    expect(stream).toHaveBeenCalledTimes(1);
    expect(await messagesToday(owner("erin"))).toBe(1);
  });

  it("spends only the asking end user's allowance, and the tenant's", async () => {
    const { ask } = asker({ messagesPerUserPerDay: 1, messagesPerTenantPerDay: 2 });
    expect((await ask("fay", "contoso")).ok).toBe(true);
    expect(await ask("fay", "contoso")).toMatchObject({ limit: "user-messages" });
    // Another end user of the same tenant still has their own message.
    expect((await ask("gus", "contoso")).ok).toBe(true);
    // The tenant's two are now spent, whoever asks next.
    expect(await ask("hal", "contoso")).toMatchObject({ limit: "tenant-messages" });
    // Another tenant's end user is untouched.
    expect((await ask("fay", "fabrikam")).ok).toBe(true);
    expect(await messagesToday(owner("hal", "contoso"))).toBe(0);
  });
});
