import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ recordMetricRequest: vi.fn() }));
vi.mock("@/lib/config/server-environment", () => ({ serverEnvironment: () => ({}) }));
vi.mock("@/lib/assistant/metric-requests", () => ({
  recordMetricRequest: mocks.recordMetricRequest,
}));

import type { ChatMode } from "./chat-types";
import { chatSetup } from "./prompts";
import { runTool, toolsFor } from "./tools";

const published = {
  kind: "published",
  contract: { datasets: [] },
  businessProfile: {},
  allCustomers: true,
} as unknown as ChatMode;
const analyst = { ...published, modelChanges: "request" } as ChatMode;

const names = (mode: ChatMode) => toolsFor(mode).map((spec) => spec.tool.name);
const text = (mode: ChatMode) =>
  chatSetup(mode)
    .system.map((block) => block.text)
    .join("\n");

describe("Production's chat for an Analyst", () => {
  beforeEach(() => vi.clearAllMocks());

  it("asks the team for a missing metric instead of offering a draft", () => {
    expect(names(published)).toContain("propose_draft");
    expect(names(published)).not.toContain("request_metric");
    expect(names(analyst)).toContain("request_metric");
    expect(names(analyst)).not.toContain("propose_draft");
    // Everything else an editor's Production chat has, an Analyst's has too.
    expect(names(analyst).filter((name) => name !== "request_metric")).toEqual(
      names(published).filter((name) => name !== "propose_draft"),
    );
  });

  it("never mentions drafts or the model's machinery in its instructions", () => {
    const prompt = text(analyst);
    expect(prompt).not.toContain("propose_draft");
    expect(prompt).toContain("request_metric");
    expect(prompt).toContain("This user is an Analyst");
    expect(text(published)).not.toContain("This user is an Analyst");
  });

  it("answers 'what can I ask about' from the model, in plain words, for everyone", () => {
    for (const mode of [published, analyst])
      expect(text(mode)).toContain("When the user asks what they can ask about");
  });

  it("keeps probes hidden and does not invent history from current snapshots", () => {
    for (const mode of [published, analyst]) {
      expect(text(mode)).toContain("Use display=inspect only for an intermediate query");
      expect(text(mode)).toContain(
        "current-state or latest-row dataset cannot reconstruct historical values",
      );
    }
  });

  it("records the request as the member, and refuses a blank one", async () => {
    mocks.recordMetricRequest.mockResolvedValue({ id: "r1" });
    const outcome = await runTool(
      { id: "t1", name: "request_metric", input: { request: "  Net revenue by month  " } },
      analyst,
      { projectId: "p1", userId: "u1" },
      { contract: null },
    );
    expect(outcome.isError).toBe(false);
    expect(mocks.recordMetricRequest).toHaveBeenCalledWith({
      projectId: "p1",
      userId: "u1",
      request: "Net revenue by month",
    });
    const blank = await runTool(
      { id: "t2", name: "request_metric", input: { request: " " } },
      analyst,
      { projectId: "p1", userId: "u1" },
      { contract: null },
    );
    expect(blank.isError).toBe(true);
    expect(mocks.recordMetricRequest).toHaveBeenCalledTimes(1);
  });

  it("passes the store's refusal back to the assistant", async () => {
    mocks.recordMetricRequest.mockRejectedValue(new Error("You have 20 open requests."));
    const outcome = await runTool(
      { id: "t1", name: "request_metric", input: { request: "Churn by plan" } },
      analyst,
      { projectId: "p1", userId: "u1" },
      { contract: null },
    );
    expect(outcome).toMatchObject({ isError: true, content: "You have 20 open requests." });
  });

  it("refuses request_metric to an editor's chat, which offers drafts", async () => {
    const outcome = await runTool(
      { id: "t1", name: "request_metric", input: { request: "Churn" } },
      published,
      { projectId: "p1", userId: "u1" },
      { contract: null },
    );
    expect(outcome.isError).toBe(true);
    expect(mocks.recordMetricRequest).not.toHaveBeenCalled();
  });
});
