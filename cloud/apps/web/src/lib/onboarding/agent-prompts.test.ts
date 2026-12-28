import { describe, expect, it } from "vitest";
import {
  backendAccessPrompt,
  connectMcpPrompt,
  connectOverviewPrompt,
  connectReactPrompt,
  connectServerPrompt,
  jwtAccessPrompt,
  mintedAccessPrompt,
  scopeInCodePrompt,
} from "./agent-prompts";

const base = {
  customerOrigin: "https://acme-prod.hypequery.app",
  dataset: { name: "orders", path: "/api/analytics/datasets/orders/query" },
};

describe("Customer access agent prompts", () => {
  it("names the exact issuer, audience, claim and endpoint for JWTs", () => {
    const prompt = jwtAccessPrompt({
      ...base,
      provider: "Auth0",
      issuer: "https://acme.us.auth0.com/",
      audience: "https://api.acme.com",
      tenantClaim: "org_id",
      getToken: "const token = await getAccessTokenSilently();",
    });
    expect(prompt).toContain("issuer (iss): https://acme.us.auth0.com/");
    expect(prompt).toContain("audience (aud): https://api.acme.com");
    expect(prompt).toContain("customer claim: org_id");
    expect(prompt).toContain(
      "POST https://acme-prod.hypequery.app/api/analytics/datasets/orders/query",
    );
    expect(prompt).toMatch(/Verify:/);
    expect(prompt).toMatch(/stop and ask me/);
    expect(prompt).toMatch(/Never put a hypequery server key/);
  });

  it("keeps the minted token route's key on the server and the tenant out of the browser's hands", () => {
    const prompt = mintedAccessPrompt({ ...base, permissionSet: "all-datasets" });
    expect(prompt).toContain("POST https://acme-prod.hypequery.app/embed/tokens");
    expect(prompt).toContain('"permissionSet": "all-datasets"');
    expect(prompt).toContain("never let the browser choose the tenantId");
    expect(prompt).toMatch(/stop and ask me/);
    expect(prompt).toMatch(/Verify:/);
    expect(prompt).toMatch(/must never reach browser code/);
  });

  it("sends the tenant header from server code only for backend calls", () => {
    const prompt = backendAccessPrompt({ ...base, dataset: null });
    expect(prompt).toContain("x-hypequery-tenant-id");
    expect(prompt).toContain("(ask me which one)");
    expect(prompt).toMatch(/Never send the key to the browser/);
  });

  it("still scopes a dataset in code", () => {
    expect(scopeInCodePrompt({ dataset: "orders", column: "tenant_id" })).toContain(
      "Add tenantKey: 'tenant_id' to it.",
    );
  });
});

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
