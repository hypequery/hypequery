import { describe, expect, it } from "vitest";
import {
  changeSentence,
  contractLabels,
  feedbackItem,
  requestItem,
  sortInbox,
  type FeedbackRow,
  type RequestRow,
} from "./inbox-items";

const feedback = (over: Partial<FeedbackRow> = {}): FeedbackRow => ({
  id: "f1",
  number: 12,
  kind: "flag",
  status: "open",
  nodeId: "measure:gross_revenue",
  text: "Revenue should be net of refunds.",
  summary: {
    question: "Revenue by region last month",
    title: "Revenue by region",
    dataset: "orders",
  },
  diagnosis: null,
  trace: null,
  fix: null,
  origin: "feedback",
  recordId: "record-1",
  draftId: null,
  draftName: null,
  releasedIn: null,
  tenantId: null,
  createdAt: "2026-11-24T09:00:00.000Z",
  updatedAt: "2026-11-24T09:00:00.000Z",
  closedAt: null,
  authorName: "Ana",
  authorEmail: "ana@acme.com",
  closedByName: null,
  closedByEmail: null,
  ...over,
});

const request = (over: Partial<RequestRow> = {}): RequestRow => ({
  id: "r1",
  request: "Churn by plan",
  trace: null,
  createdAt: "2026-11-23T09:00:00.000Z",
  resolvedAt: null,
  resolution: null,
  authorName: null,
  authorEmail: "bo@acme.com",
  resolverName: null,
  resolverEmail: null,
  ...over,
});

describe("inbox items", () => {
  it("shows a flag's number, sender, title, step and the member's words, and seeds a draft", () => {
    expect(feedbackItem(feedback())).toMatchObject({
      source: "feedback",
      kind: "flag",
      number: 12,
      from: "Ana",
      title: "Revenue by region",
      step: "Gross revenue",
      words: "Revenue should be net of refunds.",
      status: "open",
      question: "Revenue by region last month",
      answer: true,
      draftSeed:
        "Flag #12 on “Revenue by region” (Gross revenue). They asked “Revenue by region last month”. They said “Revenue should be net of refunds.”",
      closedAt: null,
    });
  });

  it("shows a correction's diagnosis and proposed fix", () => {
    const item = feedbackItem(
      feedback({
        kind: "correction",
        status: "previewed",
        text: null,
        diagnosis: {
          causes: [
            {
              cause: "glossary-missing",
              evidence: "Revenue isn't in the glossary.",
              fix: { target: "glossary", term: "revenue", meaning: "Net of refunds." },
            },
          ],
        },
      }),
    );
    expect(item).toMatchObject({
      kind: "correction",
      status: "open",
      cause: "Glossary missing or ambiguous: Revenue isn't in the glossary.",
      fix: "Add “revenue” to the glossary: Net of refunds.",
    });
    expect(item.draftSeed).toContain("Proposed fix: Add “revenue” to the glossary");
  });

  it("offers no draft for a bare thumbs-down, and names a customer's feedback", () => {
    const item = feedbackItem(
      feedback({
        kind: "thumbs-down",
        text: null,
        authorName: null,
        authorEmail: null,
        tenantId: "acme-co",
      }),
    );
    expect(item).toMatchObject({ kind: "flag", thumbsDown: true, from: "A customer" });
    expect(item.draftSeed).toBeNull();
    // A customer's answer is scoped to them: it isn't opened here.
    expect(item.answer).toBe(false);
  });

  it("says who closed it and when, and when a release fixed it", () => {
    expect(
      feedbackItem(
        feedback({
          status: "dismissed",
          closedAt: "2026-11-25T10:00:00.000Z",
          closedByEmail: "dev@acme.com",
        }),
      ),
    ).toMatchObject({
      status: "dismissed",
      closedAt: "2026-11-25T10:00:00.000Z",
      closedBy: "dev@acme.com",
    });
    expect(
      feedbackItem(
        feedback({
          status: "released",
          releasedIn: 15,
          draftName: "fix-revenue",
          updatedAt: "2026-11-25T11:00:00.000Z",
        }),
      ),
    ).toMatchObject({ status: "released", releasedIn: 15, closedAt: "2026-11-25T11:00:00.000Z" });
  });

  it("shows a request as sent, and a correction sent to the team with only its trace's reading", () => {
    expect(requestItem(request())).toMatchObject({
      kind: "request",
      from: "bo@acme.com",
      words: "Churn by plan",
      draftSeed: "Churn by plan",
      trace: null,
    });
    const item = requestItem(
      request({
        request: "Correction to “Revenue by region” (Revenue). Should be net",
        trace: {
          title: "Revenue by region",
          question: "Revenue by region",
          partId: "measure:gross_revenue",
          reading: {
            parts: [{ id: "measure:gross_revenue", label: "Revenue", state: "plain", score: 0.9 }],
            summary: "Read as gross revenue",
          },
          events: [{ kind: "private" }],
        },
      }),
    );
    expect(item).toMatchObject({ kind: "correction", title: "Revenue by region", step: "Revenue" });
    expect(item.trace).toEqual({
      question: "Revenue by region",
      parts: [{ id: "measure:gross_revenue", label: "Revenue", state: "plain" }],
      summary: "Read as gross revenue",
      partId: "measure:gross_revenue",
    });
  });

  it("sorts open items newest first and closed ones by when they closed", () => {
    const older = feedbackItem(feedback({ id: "a", createdAt: "2026-11-01T00:00:00.000Z" }));
    const newer = requestItem(request({ id: "b", createdAt: "2026-11-02T00:00:00.000Z" }));
    expect(sortInbox([older, newer], "open").map((item) => item.id)).toEqual(["b", "a"]);
    const closedLate = feedbackItem(
      feedback({ id: "c", status: "dismissed", closedAt: "2026-11-20T00:00:00.000Z" }),
    );
    const closedEarly = requestItem(
      request({ id: "d", resolvedAt: "2026-11-10T00:00:00.000Z", resolution: "drafted" }),
    );
    expect(sortInbox([closedEarly, closedLate], "closed").map((item) => item.id)).toEqual([
      "c",
      "d",
    ]);
  });

  it("labels a step as the data model does, and never shows a raw name or a dataset", () => {
    const labelOf = contractLabels({
      datasets: [
        {
          name: "orders",
          measures: [{ name: "gross_revenue", label: "Gross revenue (EUR)" }],
          dimensions: [{ name: "unit_id", label: "Unit ID" }],
        },
      ],
    });
    expect(feedbackItem(feedback(), labelOf).step).toBe("Gross revenue (EUR)");
    expect(feedbackItem(feedback({ nodeId: "dimension:unit_id" }), labelOf).step).toBe("Unit ID");
    expect(feedbackItem(feedback({ nodeId: "measure:orders.unit_id" }), labelOf).step).toBe(
      "Unit ID",
    );
    // Unlabelled: a readable name, not the raw one.
    expect(feedbackItem(feedback({ nodeId: "measure:bookings_count" }), labelOf).step).toBe(
      "Bookings count",
    );
    expect(feedbackItem(feedback({ nodeId: "dataset:orders" }), labelOf).step).toBeNull();
  });

  it("shows a correction sent to the team with its note, proposed change and trace", () => {
    const item = feedbackItem(
      feedback({
        kind: "correction",
        text: "Glossary for “revenue”",
        trace: {
          question: "Revenue by region",
          partId: "measure:gross_revenue",
          reading: { parts: [{ id: "measure:gross_revenue", label: "Revenue", state: "plain" }] },
          fix: { target: "glossary", term: "revenue", meaning: "Net of refunds." },
        },
      }),
    );
    expect(item).toMatchObject({
      kind: "correction",
      step: "Revenue",
      words: "Glossary for “revenue”",
      fix: "Add “revenue” to the glossary: Net of refunds.",
      trace: { question: "Revenue by region", partId: "measure:gross_revenue" },
    });
    expect(item.draftSeed).toContain("Proposed fix: Add “revenue” to the glossary");
  });

  it("says in one line what a draft changed, with the model's labels", () => {
    const labelOf = contractLabels({
      datasets: [{ name: "trips", measures: [{ name: "fare_revenue", label: "Fare revenue" }] }],
    });
    const item = feedbackItem(
      feedback({
        status: "inDraft",
        draftId: "d1",
        draftName: "plan-synonyms",
        fix: {
          target: "field-metadata",
          dataset: "trips",
          field: "fare_revenue",
          synonyms: ["GBP"],
        },
      }),
      labelOf,
    );
    expect(item.change).toBe("Added “GBP” as a synonym of Fare revenue");
    expect(item.draft).toEqual({ id: "d1", name: "plan-synonyms" });
  });

  it("phrases each kind of change", () => {
    expect(changeSentence({ target: "convention", text: "Use fiscal quarters" })).toBe(
      "Add a convention: Use fiscal quarters",
    );
    expect(
      changeSentence(
        {
          target: "field-metadata",
          dataset: "orders",
          field: "unit_id",
          label: "Unit",
          synonyms: ["a", "b"],
        },
        undefined,
        true,
      ),
    ).toBe("Added “a”, “b” as synonyms of Unit id; renamed Unit id to “Unit”");
    expect(changeSentence({ target: "model", request: "Add net revenue" })).toBe(
      "Change the data model: Add net revenue",
    );
  });
});
