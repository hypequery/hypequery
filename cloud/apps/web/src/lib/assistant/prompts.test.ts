import { describe, expect, it } from "vitest";
import { chatSetup, semanticDraftSystemPrompt } from "./prompts";
import type { ChatMode } from "./chat-types";

const prompt = semanticDraftSystemPrompt(
  { database: "db", tables: [], truncated: false },
  undefined,
  "setup",
);

describe("setup drafting prompt", () => {
  it("builds stored-aggregate measures from their selected source, merging states only without one", () => {
    expect(prompt).toContain(
      "When that source table is selected, build the measures from the source (active users as countDistinct of events.user_id over its time field) and leave the aggregate table out of the model",
    );
    expect(prompt).toContain(
      "Only when no source table is selected, read the states with merge measures",
    );
  });
  it("treats an addressed finding as handled, never as still open", () => {
    expect(prompt).toContain("A numberFinding with addressed: true is handled");
    expect(prompt).toContain("tell the user it is still open");
  });
  it("ends a finished turn with where things stand and what to do next", () => {
    expect(prompt).toContain("Acknowledge what is done first.");
    expect(prompt).toContain("confirm those in the review pane and then publish there");
    expect(prompt).toContain("Never end a turn on a limitation");
  });
  it("counts events by distinct id when M6 finds repeated ids", () => {
    expect(prompt).toContain(
      "when an M6 finding says sampled rows repeat an event id (retried or duplicated events), define event counts as countDistinct of that id column (countDistinct(event_id))",
    );
  });
});

describe("Production chat numbers it hasn't read, partial periods and limits", () => {
  const { system } = chatSetup({
    kind: "published",
    contract: { datasets: [] },
    businessProfile: {},
    allCustomers: true,
  } as unknown as ChatMode);
  const text = system.map((block) => block.text).join("\n");
  it("cites only numbers it read, never an unread total row", () => {
    expect(text).toContain("Never state, or point the user to, a number you haven't read");
  });
  it("says where the data ends, and calls a query's limit a query's", () => {
    expect(text).toContain("say where the data ends");
    expect(text).toContain("Never say a session budget is used up");
  });
  it("names calculated columns and doesn't say where questions appear", () => {
    expect(text).toContain("readable name in chart.labels");
    expect(text).toContain('Don\'t say where the questions appear ("above", "below")');
  });
  it("drafts NPS on its -100 to 100 scale", () => {
    expect(prompt).toContain("NPS is (promoters − detractors) / responses × 100");
  });
});

describe("Production chat replies (smoke test B4–B6)", () => {
  const { system } = chatSetup({
    kind: "published",
    contract: { datasets: [] },
    businessProfile: {},
    allCustomers: true,
  } as unknown as ChatMode);
  const text = system.map((block) => block.text).join("\n");

  it("gives only the final answer, never the attempts before it", () => {
    expect(text).toContain("Never describe earlier attempts or corrections");
  });

  it("keeps a refusal to a sentence or two and one suggestion", () => {
    expect(text).toContain(
      "When something can't be answered or done, say why in a sentence or two and suggest one thing that can",
    );
  });

  it("mentions a measure's provisional status once per chat, per measure", () => {
    expect(text).toContain("once per chat for each measure");
    expect(text).toContain("even when get_model or a tool result repeats the caveat");
  });
});
