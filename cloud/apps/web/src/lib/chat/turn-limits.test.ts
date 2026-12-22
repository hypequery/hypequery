import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CHAT_ROUTE_MAX_SECONDS, TURN_CLAIM_MS, TURN_DEADLINE_MS, isDeadline } from "./turn-limits";

const app = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../app");

/** Every route a chat turn runs in, or that claims a thread for as long. */
const CHAT_ROUTES = [
  "api/semantic-draft/chat/route.ts",
  "api/assistant/threads/[threadId]/compact/route.ts",
  "api/gateway/[project]/embed/threads/[[...path]]/route.ts",
  // MCP's `ask`, and the customer origin's embed threads.
  "api/gateway/[project]/mcp/route.ts",
  "api/customer-gateway/[[...path]]/route.ts",
];

describe("chat turn limits", () => {
  it.each(CHAT_ROUTES)("%s declares the shared maxDuration", (route) => {
    const source = readFileSync(path.join(app, route), "utf8");
    const declared = /export const maxDuration = (\d+);/.exec(source)?.[1];
    expect(Number(declared)).toBe(CHAT_ROUTE_MAX_SECONDS);
  });

  it("ends a turn before its route, and a claim outlives both", () => {
    expect(TURN_DEADLINE_MS).toBeLessThan(CHAT_ROUTE_MAX_SECONDS * 1_000);
    expect(TURN_CLAIM_MS).toBeGreaterThan(CHAT_ROUTE_MAX_SECONDS * 1_000);
  });

  it("tells a deadline from a Stop, through a combined signal too", async () => {
    const stop = new AbortController();
    const combined = AbortSignal.any([stop.signal, AbortSignal.timeout(1)]);
    expect(isDeadline(combined)).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(isDeadline(combined)).toBe(true);
    const stopped = new AbortController();
    stopped.abort();
    expect(isDeadline(AbortSignal.any([stopped.signal, AbortSignal.timeout(60_000)]))).toBe(false);
    expect(isDeadline(undefined)).toBe(false);
  });
});
