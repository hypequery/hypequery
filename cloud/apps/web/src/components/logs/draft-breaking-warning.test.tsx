import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { DraftBreakingWarning } from "./draft-breaking-warning";

const DRAFT = "6f1c2a8e-4b1d-4c3e-9a7f-2d5e8b9c0a1f";
const field = {
  label: "orders.revenue",
  dataset: "orders",
  item: "measure" as const,
  name: "revenue",
  change: "removed" as const,
  reasons: ["The measure is removed; requests that ask for it fail."],
};

describe("DraftBreakingWarning", () => {
  it("names the key and field and links to the draft's Review page", () => {
    const html = renderToStaticMarkup(
      <DraftBreakingWarning
        warning={{
          draftId: DRAFT,
          draftName: "drop-revenue",
          fields: [field],
          callers: [
            {
              actorKind: "credential",
              actorId: "key-1",
              label: "Billing export",
              transports: ["rest"],
              requests: 12,
              lastSeenAt: "2026-10-17T10:00:00.000Z",
              fields: ["orders.revenue"],
            },
          ],
          days: 7,
          truncated: false,
        }}
      />,
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain("breaks");
    expect(html).toContain("Billing export");
    expect(html).toContain("12 requests");
    expect(html).toContain("orders.revenue");
    expect(html).toContain(`href="/datasets/review?draft=${DRAFT}"`);
  });

  it("states when no caller used the broken fields, still linking to Review", () => {
    const html = renderToStaticMarkup(
      <DraftBreakingWarning
        warning={{
          draftId: DRAFT,
          draftName: "drop-revenue",
          fields: [field],
          callers: [],
          days: 7,
          truncated: false,
        }}
      />,
    );
    expect(html).toContain('role="status"');
    expect(html).toContain("no API key or MCP client used");
    expect(html).toContain(`href="/datasets/review?draft=${DRAFT}"`);
  });
});
