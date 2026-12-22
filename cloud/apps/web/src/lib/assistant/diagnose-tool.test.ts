import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ appendOutcomeEvent: vi.fn() }));
vi.mock("@/lib/config/server-environment", () => ({ serverEnvironment: () => ({}) }));
vi.mock("@/lib/control-plane/access", () => ({}));
vi.mock("@/lib/semantic-draft/evidence/ledger-store", () => ({ readDraftLedger: async () => [] }));
vi.mock("@/lib/semantic-draft/draft/store", () => ({}));
vi.mock("@/lib/chat-record/store", () => ({ appendOutcomeEvent: mocks.appendOutcomeEvent }));

import type { ChatMode } from "./chat-types";
import { chatSetup } from "./prompts";
import { runTool, toolsFor } from "./tools";

const published = {
  kind: "published",
  contract: { datasets: [] },
  businessProfile: {},
} as unknown as ChatMode;
const flagged = {
  ...published,
  flag: {
    answerId: "toolu_1",
    recordId: "record-1",
    partId: "measure:gross_revenue",
    reason: "Wrong definition",
    record: {
      recordId: "record-1",
      answerId: "toolu_1",
      turnIndex: 0,
      reading: null,
      attempts: [],
    },
  },
} as unknown as ChatMode;
const context = { projectId: "project-1", userId: "user-1", recordEvent: vi.fn() };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.appendOutcomeEvent.mockResolvedValue(3);
});

describe("diagnose", () => {
  it("is offered only on a message that flags an answer, with the trace in the prompt", () => {
    const names = (mode: ChatMode) => toolsFor(mode).map((spec) => spec.tool.name);
    expect(names(published)).not.toContain("diagnose");
    expect(names(flagged)).toContain("diagnose");
    const block = chatSetup(flagged).system.find((entry) =>
      entry.text.startsWith("The member flagged"),
    );
    expect(block?.text).toContain("Call diagnose first");
    expect(block?.text).toContain("<flagged_trace>");
  });

  it("records the diagnosis on this turn and on the flagged answer, and streams it", async () => {
    const diagnosis = {
      causes: [
        {
          cause: "glossary-missing",
          evidence: "Revenue isn't in the glossary.",
          nodeId: "measure:gross_revenue",
          fix: {
            target: "glossary",
            term: "Revenue",
            meaning: "After refunds.",
            field: "orders.net_revenue",
            // A field the target doesn't use is dropped, not refused.
            text: "",
          },
        },
      ],
    };
    const outcome = await runTool(
      { id: "d1", name: "diagnose", input: diagnosis },
      flagged,
      context,
      { contract: null },
    );
    expect(outcome.isError).toBe(false);
    expect(outcome.events).toEqual([
      expect.objectContaining({ type: "diagnosis", answerId: "toolu_1", recordId: "record-1" }),
    ]);
    expect(context.recordEvent).toHaveBeenCalledWith(
      "diagnosis",
      expect.objectContaining({ flaggedAnswerId: "toolu_1", reason: "Wrong definition" }),
    );
    expect(mocks.appendOutcomeEvent).toHaveBeenCalledWith(
      { projectId: "project-1", userId: "user-1" },
      "record-1",
      expect.objectContaining({ kind: "diagnosis", answerId: "toolu_1", actorId: "user-1" }),
    );
  });

  it("refuses a diagnosis with no causes", async () => {
    const outcome = await runTool(
      { id: "d1", name: "diagnose", input: { causes: [] } },
      flagged,
      context,
      { contract: null },
    );
    expect(outcome.isError).toBe(true);
    expect(mocks.appendOutcomeEvent).not.toHaveBeenCalled();
  });
});
