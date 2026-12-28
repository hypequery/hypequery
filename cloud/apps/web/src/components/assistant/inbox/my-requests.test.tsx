import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MyRequests, requestLine } from "./my-requests";
import {
  REQUEST_SHARED_WITH_TEAM,
  SHARED_WITH_PRODUCT_TEAM,
  SHARED_WITH_TEAM,
} from "./shared-notice";

const at = "2026-11-24T09:00:00.000Z";

describe("an Analyst's requests", () => {
  it("shows the team's reply from the Inbox, briefly", () => {
    expect(requestLine({ resolution: null })).toBe("Waiting for your team");
    expect(requestLine({ resolution: "drafted" })).toBe("Reviewed by your team: done");
    expect(requestLine({ resolution: "dismissed" })).toBe("Reviewed by your team: won't do");
    const html = renderToStaticMarkup(
      <MyRequests
        requests={[
          { id: "a", request: "Churn by plan", createdAt: at, resolution: "dismissed" },
          { id: "b", request: "NRR", createdAt: at, resolution: null },
        ]}
      />,
    );
    expect(html).toContain("Churn by plan");
    expect(html).toContain("Reviewed by your team: won&#x27;t do");
    expect(html).toContain("Waiting for your team");
  });

  it("renders nothing without requests", () => {
    expect(renderToStaticMarkup(<MyRequests requests={[]} />)).toBe("");
  });
});

describe("what the sender is told is shared", () => {
  it("is one plain sentence each", () => {
    expect(SHARED_WITH_TEAM).toBe("Your question and this answer will be sent to your team.");
    expect(REQUEST_SHARED_WITH_TEAM).toBe("Your request will be sent to your team.");
    expect(SHARED_WITH_PRODUCT_TEAM).toBe(
      "Your question and this answer will be sent to the team.",
    );
  });
});
