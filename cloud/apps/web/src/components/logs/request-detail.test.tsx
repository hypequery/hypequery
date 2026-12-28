import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/ui/sheet", () => {
  const Pass = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  return {
    Sheet: Pass,
    SheetClose: Pass,
    SheetContent: Pass,
    SheetDescription: Pass,
    SheetHeader: Pass,
    SheetTitle: Pass,
  };
});

import type { RequestLogEntry } from "@/lib/request-logs/model";
import { RequestDetail } from "./request-detail";

const entry = {
  requestId: "11111111-1111-4111-8111-111111111111",
  traceId: "0".repeat(32),
  draftId: null,
  transport: "rest",
  operation: "access",
  datasetName: null,
  activationRevision: null,
  releaseIdentity: null,
  releaseVersion: null,
  method: "POST",
  path: "/api/analytics/datasets/orders/query",
  requestBody: null,
  status: 403,
  durationMs: 4,
  responseBytes: 120,
  cacheStatus: "not-applicable",
  actorKind: "credential",
  actorLabel: "idp tokens",
  endUser: null,
  tenantId: "disabled-co",
  outcomeCategory: "forbidden",
  failureCode: "HQ_CLOUD_ACCESS_TENANT_DISABLED",
  responseRows: null,
  startedAt: "2026-11-14T12:00:00.000Z",
  completedAt: "2026-11-14T12:00:00.004Z",
} satisfies RequestLogEntry;

describe("RequestDetail refusal reason", () => {
  it("explains the cause, the fix and what the caller saw, linking the code's docs", () => {
    const html = renderToStaticMarkup(
      <RequestDetail
        entry={entry}
        retentionDays={7}
        canViewRequestBodies={false}
        onClose={() => undefined}
      />,
    );
    expect(html).toContain("Customer disabled");
    expect(html).toContain("Enable the customer");
    expect(html).toContain("403 HQ_CLOUD_GATEWAY_TENANT_FORBIDDEN");
    expect(html).toContain("https://hypequery.com/docs/errors/access-tenant-disabled");
  });

  it("shows no reason panel for an ordinary failure", () => {
    const html = renderToStaticMarkup(
      <RequestDetail
        entry={{ ...entry, operation: "dataset-query", failureCode: "HQ_SEMANTIC_FORBIDDEN" }}
        retentionDays={7}
        canViewRequestBodies={false}
        onClose={() => undefined}
      />,
    );
    expect(html).not.toContain("refusal-heading");
  });
});
