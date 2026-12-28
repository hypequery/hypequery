import { describe, expect, it } from "vitest";
import { aiSdkPrompt, chatTokenSource, embedChatPrompt, pythonPrompt } from "./guide-snippets";

describe("Connect's prompts", () => {
  it("gives the chat embed a token per user: the app's JWT, or one its backend mints", () => {
    expect(chatTokenSource("jwt")).toBe("jwt");
    expect(chatTokenSource("minted")).toBe("minted");
    expect(chatTokenSource(null)).toBe("minted");
    expect(chatTokenSource("backend")).toBe("unsupported");
    expect(chatTokenSource("internal")).toBe("unsupported");
    expect(embedChatPrompt({ origin: "https://acme.hypequery.app", source: "minted" })).toContain(
      "https://acme.hypequery.app/embed/tokens",
    );
  });

  it("keeps keys on the server and names the customer only where each sees their own rows", () => {
    expect(pythonPrompt({ origin: "o", perCustomer: false })).not.toContain(
      "x-hypequery-tenant-id",
    );
    expect(pythonPrompt({ origin: "o", perCustomer: true })).toContain("x-hypequery-tenant-id");
    expect(aiSdkPrompt("https://cloud.example/mcp")).toContain("on the server only");
  });
});

describe("the Claude Code command", () => {
  it("quotes the prompt for the shell, single quotes included", async () => {
    const { claudeCodeCommand } = await import("@/components/app/connect-dialog");
    expect(claudeCodeCommand("Don't stop")).toBe(`claude 'Don'\\''t stop'`);
  });
});
