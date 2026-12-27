import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
  usePathname: () => "/logs",
  useSearchParams: () => new URLSearchParams("source=embedded-chat"),
}));

import type { AssistantLogEntry } from "@/lib/request-logs/assistant-model";
import { summarizeRequestLogs } from "@/lib/request-logs/model";
import { RequestLogWorkspace } from "./request-log-workspace";

const entry: AssistantLogEntry = {
  requestId: "0b6f1c9e-1d2a-4c3b-8e4f-5a6b7c8d9e0f",
  surface: "embedded-chat",
  draftId: null,
  threadId: "7d0c2c1e-3b8a-4f6e-9a51-2c4d6e8f0a1b",
  actorKind: "end-user",
  actorLabel: "User bbbbbbbb",
  endUserSubjectHash: "b".repeat(64),
  tenantId: "northwind",
  model: "claude-sonnet-5-5",
  inputTokens: 1_200,
  outputTokens: 80,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  modelRequests: 2,
  toolCalls: [{ name: "run_query", outcome: "ok", requestIds: [] }],
  status: 200,
  outcome: "success",
  errorCode: null,
  durationMs: 2_400,
  startedAt: "2026-11-14T08:00:00.000Z",
  completedAt: "2026-11-14T08:00:02.400Z",
};

describe("Logs with an assistant source", () => {
  it("lists assistant turns with caller, tenant, tools, outcome and tokens", () => {
    const html = renderToStaticMarkup(
      <RequestLogWorkspace
        overview={{
          entries: [],
          summary: summarizeRequestLogs([]),
          retentionDays: 7,
          nextCursor: null,
        }}
        assistantOverview={{
          entries: [entry],
          summary: summarizeRequestLogs([
            { status: 200, durationMs: 2_400, cacheStatus: "not-applicable" },
          ]),
          retentionDays: 7,
          nextCursor: null,
        }}
        initialFilters={{
          query: "",
          timeRange: "24h",
          status: "all",
          cache: "all",
          source: "embedded-chat",
        }}
        targetFilter={{ selected: { kind: "all" }, draftFound: true, drafts: [] }}
        breakingWarning={null}
        connectionConfigured
        hasActiveDeployment
        canConfigure={false}
        canDeploy={false}
        canViewRequestBodies={false}
        target={{ project: "acme:analytics", environment: "production" } as never}
      />,
    );
    expect(html).toContain("Turns");
    expect(html).toContain("Embedded chat");
    expect(html).toContain("claude-sonnet-5-5");
    expect(html).toContain("1 tool call: run_query");
    expect(html).toContain("User bbbbbbbb");
    expect(html).toContain("northwind");
    expect(html).toContain("Answered");
    expect(html).toContain("1.2k · 80");
    // One page: the pager stays hidden; the table is named for what it lists.
    expect(html).toContain('aria-label="Assistant turns"');
  });
});
