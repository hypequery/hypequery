import { expect, it, vi } from "vitest";
const { execute } = vi.hoisted(() => ({ execute: vi.fn(async () => ({ rows: [] })) }));
vi.mock("@/db", async () => {
  const { drizzle } = await import("drizzle-orm/node-postgres");
  return { db: drizzle({ client: { query: execute } as never }) };
});
import { readBreakingUsageRows } from "./store";
it("binds the reporting window and scopes API key labels and OAuth client grants to the log project", async () => {
  await readBreakingUsageRows("env", {
    since: new Date("2026-10-11"),
    until: new Date("2026-10-18"),
    datasets: ["orders"],
  });
  const [config, parameters] = execute.mock.calls[0] as unknown as [{ text: string }, unknown[]];
  expect(config.text).toContain(
    '"gateway_credential"."project_id" = "gateway_request_log"."project_id"',
  );
  expect(config.text).toContain(
    '"mcp_oauth_grant"."project_id" = "gateway_request_log"."project_id"',
  );
  expect(config.text).toContain('"gateway_request_log"."draft_id" is null');
  expect(config.text).toContain('"gateway_request_log"."started_at" <');
  expect(parameters).toContain("env");
  expect(parameters).toContain("orders");
  expect(parameters.at(-1)).toBe(2001);
});
