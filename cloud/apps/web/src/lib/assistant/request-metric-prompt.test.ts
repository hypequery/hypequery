import { describe, expect, it } from "vitest";
import { chatSetup } from "./prompts";
import type { ChatMode } from "./chat-types";

describe("an Analyst's request to the team", () => {
  it("says the team will see the request before it is sent", () => {
    const { system } = chatSetup({
      kind: "published",
      contract: { datasets: [] },
      businessProfile: {},
      allCustomers: true,
      modelChanges: "request",
    } as unknown as ChatMode);
    const text = system.map((block) => block.text).join("\n");
    expect(text).toContain("saying in the same sentence that the team will see the request");
  });
});
