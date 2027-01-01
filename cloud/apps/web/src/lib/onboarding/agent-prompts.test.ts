import { describe, expect, it } from "vitest";
import {
  connectMcpPrompt,
  connectOverviewPrompt,
  connectReactPrompt,
  connectServerPrompt,
} from "./agent-prompts";

describe("Connect agent prompts", () => {
  const origin = "https://acme-prod.hypequery.app";
  it("names the customer header for server calls only when access is per customer", () => {
    const per = connectServerPrompt({
      customerOrigin: origin,
      dataset: "orders",
      perCustomer: true,
    });
    expect(per).toContain("x-hypequery-tenant-id");
    expect(per).toContain('start with "orders"');
    const team = connectServerPrompt({ customerOrigin: origin, dataset: null, perCustomer: false });
    expect(team).not.toContain("x-hypequery-tenant-id");
    expect(team).toContain("ask me which");
  });
  it("sends server-only access modes to the server prompt", () => {
    expect(
      connectReactPrompt({
        appOrigin: "https://app.example.com",
        customerOrigin: origin,
        dataset: null,
        mode: "backend",
      }),
    ).toBe(connectServerPrompt({ customerOrigin: origin, dataset: null, perCustomer: true }));
  });
  it("keeps the minted token's customer out of the browser's hands", () => {
    const prompt = connectReactPrompt({
      appOrigin: "https://app.example.com",
      customerOrigin: origin,
      dataset: null,
      mode: "minted",
    });
    expect(prompt).toContain(`${origin}/embed/tokens`);
    expect(prompt).toContain("from the session on the server, never from the browser");
  });
  it("signs the CLI in to this instance, not hypequery Cloud", () => {
    const prompt = connectReactPrompt({
      appOrigin: "https://app.example.com",
      customerOrigin: origin,
      dataset: null,
      mode: "jwt",
    });
    expect(prompt).toContain("login --cloud-url https://app.example.com");
  });
  it("adds MCP with OAuth, or a key read from the environment and never committed", () => {
    const mcp = `${origin}/mcp`;
    expect(connectMcpPrompt({ mcp, oauth: true })).toContain("Add no key");
    const keyed = connectMcpPrompt({ mcp, oauth: false });
    expect(keyed).toContain("Bearer ${HYPEQUERY_API_KEY}");
    expect(keyed).not.toContain("HYPEQUERY_MCP_KEY");
    expect(keyed).toContain("Never commit the key");
  });
  it("asks which way before doing any, when none is chosen", () => {
    const prompt = connectOverviewPrompt({
      project: "acme:analytics",
      endpoint: origin,
      mcp: `${origin}/mcp`,
      perCustomer: false,
    });
    expect(prompt).toContain("First ask me which of these I want");
    for (const way of ["- React:", "- Server:", "- MCP:"]) expect(prompt).toContain(way);
  });
});
