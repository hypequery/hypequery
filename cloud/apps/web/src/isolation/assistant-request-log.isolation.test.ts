import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/db";
import { assistantRequestLogs } from "@/db/schema";
import { runEmbedChatTurn } from "@/lib/embed-chat/loop";
import { startAssistantRequestLog } from "@/lib/request-logs/assistant-recorder";
import {
  getAssistantLogOverview,
  recordAssistantRequest,
} from "@/lib/request-logs/assistant-store";
import { usageSubjectHash } from "@/lib/usage-metering/subject";
import { deleteExpiredRequestLogBatch } from "../../scripts/cleanup-request-logs.mjs";
import { purgeIsolationRows, seedOrganisation, type SeededOrganisation } from "./fixtures";

/**
 * Assistant turns in request history, against a migrated Postgres.
 * Rows stay inside their project and organization, and no prompt, reply,
 * tool input or result reaches the table.
 */
const PROMPT = "PROMPT-CANARY-L06 which carriers are late?";
const CANARIES = [
  "PROMPT-CANARY-L06",
  "REPLY-CANARY-L06",
  "RESULT-CANARY-L06",
  "TITLE-CANARY-L06",
  "end-user-subject-l06",
];

let acme: SeededOrganisation;
let globex: SeededOrganisation;
const DATA_REQUEST_ID = randomUUID();

function fakeClient() {
  const messages = [
    {
      stop_reason: "tool_use",
      content: [
        {
          type: "tool_use",
          id: "toolu_1",
          name: "run_query",
          input: {
            dataset: "shipments",
            title: "TITLE-CANARY-L06",
            query: { measures: ["late"], dimensions: ["carrier"] },
          },
        },
      ],
    },
    { stop_reason: "end_turn", content: [{ type: "text", text: "REPLY-CANARY-L06 DHL." }] },
  ];
  return {
    beta: {
      messages: {
        stream: () => {
          const message = {
            ...messages.shift()!,
            usage: { input_tokens: 120, output_tokens: 30, cache_read_input_tokens: 900 },
          };
          return {
            async *[Symbol.asyncIterator]() {
              for (const block of message.content as { type: string; text?: string }[])
                if (block.type === "text")
                  yield {
                    type: "content_block_delta",
                    delta: { type: "text_delta", text: block.text },
                  };
            },
            finalMessage: async () => message,
          };
        },
      },
    },
  } as never;
}

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("assistant-log-acme");
  globex = await seedOrganisation("assistant-log-globex");
});

afterAll(async () => {
  await purgeIsolationRows();
});

describe("assistant request log", () => {
  it("records an embedded turn's metadata and none of what was said", async () => {
    const subjectHash = usageSubjectHash(acme.production.id, "northwind", "end-user-subject-l06");
    const log = startAssistantRequestLog({
      projectId: acme.production.id,
      surface: "embedded-chat",
      actor: { kind: "end-user", credentialId: "cred-l06", subjectHash },
      tenantId: "northwind",
      threadId: randomUUID(),
    });
    for await (const event of runEmbedChatTurn({
      client: fakeClient(),
      model: "claude-sonnet-5-5",
      system: "catalog",
      history: [],
      text: PROMPT,
      runQuery: async () => ({
        ok: true,
        rows: [{ carrier: "RESULT-CANARY-L06", late: 4 }],
        requestId: DATA_REQUEST_ID,
      }),
      trace: log.trace,
    }))
      void event;
    await log.finish();

    const [row] = await db
      .select()
      .from(assistantRequestLogs)
      .where(eq(assistantRequestLogs.requestId, log.requestId));
    expect(row).toMatchObject({
      organizationId: acme.organizationId,
      projectId: acme.production.id,
      surface: "embedded-chat",
      actorKind: "end-user",
      actorId: "cred-l06",
      endUserSubjectHash: subjectHash,
      tenantId: "northwind",
      model: "claude-sonnet-5-5",
      modelRequests: 2,
      inputTokens: 240,
      outputTokens: 60,
      cacheReadTokens: 1_800,
      outcome: "success",
      toolCalls: [{ name: "run_query", outcome: "ok", requestIds: [DATA_REQUEST_ID] }],
    });

    // Every stored row, every column, as text: no canary anywhere.
    const scan = await db.execute<{ row: string }>(
      sql`select row_to_json(t)::text as row from assistant_request_log t`,
    );
    const stored = scan.rows.map((entry) => entry.row).join("\n");
    expect(stored).toContain(log.requestId);
    for (const canary of CANARIES) expect(stored).not.toContain(canary);
  });

  it("shows a project's turns only in that project", async () => {
    const write = (projectId: string, surface: "cloud-chat" | "embedded-chat", userId: string) =>
      recordAssistantRequest({
        requestId: randomUUID(),
        projectId,
        surface,
        actor: { kind: "member", userId },
        model: "claude-opus-5-5",
        status: 200,
        outcome: "success",
        durationMs: 40,
        startedAt: new Date(),
        completedAt: new Date(),
      });
    await write(acme.production.id, "cloud-chat", acme.ownerId);
    await write(acme.staging.id, "cloud-chat", acme.ownerId);
    await write(globex.production.id, "cloud-chat", globex.ownerId);
    // An Acme member's ID on Globex's project: the row is Globex's, and the
    // name of someone outside Globex is never joined in.
    await write(globex.other.id, "cloud-chat", acme.ownerId);

    const acmeView = await getAssistantLogOverview(acme.production.id);
    expect(acmeView.entries.length).toBeGreaterThanOrEqual(2);
    const acmeIds = new Set(acmeView.entries.map((entry) => entry.requestId));
    const acmeChat = await getAssistantLogOverview(acme.production.id, { surface: "cloud-chat" });
    expect(acmeChat.entries).toHaveLength(1);
    expect(acmeChat.entries[0]!.actorLabel).toBe(acme.ownerId);

    for (const projectId of [
      acme.staging.id,
      globex.production.id,
      globex.staging.id,
      globex.other.id,
    ]) {
      const other = await getAssistantLogOverview(projectId);
      expect(other.entries.some((entry) => acmeIds.has(entry.requestId))).toBe(false);
    }
    expect((await getAssistantLogOverview(globex.staging.id)).entries).toHaveLength(0);
    const foreign = await getAssistantLogOverview(globex.other.id);
    expect(foreign.entries).toHaveLength(1);
    expect(foreign.entries[0]!.actorLabel).toBe("Former member");

    // The organization is the project's, whatever wrote the row.
    const orgs = await db.execute<{ mismatched: number }>(
      sql`select count(*)::int as mismatched from assistant_request_log l
          join project p on p.id = l.project_id
          where l.organization_id <> p.organization_id`,
    );
    expect(orgs.rows[0]!.mismatched).toBe(0);
  });

  it("filters by tenant, end user and outcome inside the project", async () => {
    const hash = "b".repeat(64);
    await recordAssistantRequest({
      requestId: randomUUID(),
      projectId: acme.production.id,
      surface: "embedded-chat",
      actor: { kind: "end-user", credentialId: "cred-l06", subjectHash: hash },
      tenantId: "contoso",
      status: 429,
      outcome: "rejected",
      errorCode: "HQ_CLOUD_EMBED_USAGE_LIMIT:tenant-messages",
      durationMs: 3,
      startedAt: new Date(),
      completedAt: new Date(),
    });
    const errors = await getAssistantLogOverview(acme.production.id, {
      status: "error",
      tenantId: "contoso",
    });
    expect(errors.entries).toHaveLength(1);
    expect(errors.entries[0]).toMatchObject({
      outcome: "rejected",
      actorLabel: "User bbbbbbbb",
      errorCode: "HQ_CLOUD_EMBED_USAGE_LIMIT:tenant-messages",
    });
    expect(
      (await getAssistantLogOverview(acme.production.id, { endUserSubjectHash: hash })).entries,
    ).toHaveLength(1);
    expect(
      (await getAssistantLogOverview(globex.production.id, { tenantId: "contoso" })).entries,
    ).toHaveLength(0);
    // A data request ID finds the turn that made it.
    const linked = await getAssistantLogOverview(acme.production.id, { search: DATA_REQUEST_ID });
    expect(linked.entries).toHaveLength(1);
  });

  it("expires with request-log retention", async () => {
    const old = randomUUID();
    await recordAssistantRequest({
      requestId: old,
      projectId: acme.production.id,
      surface: "cloud-chat",
      actor: { kind: "member", userId: acme.ownerId },
      status: 200,
      outcome: "success",
      durationMs: 1,
      startedAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1_000),
      completedAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1_000),
    });
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    try {
      await deleteExpiredRequestLogBatch(
        pool,
        new Date(Date.now() - 7 * 24 * 60 * 60 * 1_000),
        100,
        "assistant_request_log",
      );
    } finally {
      await pool.end();
    }
    const rows = await db
      .select({ requestId: assistantRequestLogs.requestId })
      .from(assistantRequestLogs)
      .where(eq(assistantRequestLogs.requestId, old));
    expect(rows).toHaveLength(0);
  });
});
