import { describe, it, expect } from "vitest";
import {
  CONNECT_METHODS,
  connectGuideLine,
  connectionTarget,
  connectPrompts,
  connectUrls,
  type ConnectContext,
} from "./connection-target";
import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";
const target = {
  project: { protocolName: "acme:analytics", endpointSlug: "acme-analytics" },
  target: { project: "acme:analytics", environment: "production" },
} as ProvisionedDeploymentTarget;
const ORIGIN = "https://cloud.hypequery.com";
const CUSTOMER_ORIGIN = "https://acme-analytics.customers.example.com:8443";
describe("workspace connection context", () => {
  const at = { target, origin: ORIGIN, customerOrigin: CUSTOMER_ORIGIN };
  it("serves Production from the customer origin the server passed", () => {
    expect(connectionTarget(at).endpoint).toBe(CUSTOMER_ORIGIN);
  });
  it("gives the team the app-origin MCP URL", () => {
    expect(connectionTarget(at).teamMcp).toBe(`${ORIGIN}/api/gateway/acme%3Aanalytics/mcp`);
  });
  it("uses the exact staging path for draft MCP and REST, with source-appropriate model links", () => {
    const draft = connectionTarget({ ...at, draft: { id: "draft-id", source: "chat" } });
    expect(draft.endpoint).toBe(`${ORIGIN}/api/gateway/acme%3Aanalytics/draft/draft-id`);
    expect(draft.mcp).toBe(`${draft.endpoint}/mcp`);
    expect(draft.modelHref).toBe("/chat?draft=draft-id");
    expect(connectionTarget({ ...at, draft: { id: "code-id", source: "code" } }).modelHref).toBe(
      "/datasets?draft=code-id",
    );
  });
});

function context(overrides: Partial<ConnectContext> = {}): ConnectContext {
  return {
    target,
    origin: ORIGIN,
    customerOrigin: CUSTOMER_ORIGIN,
    accessMode: null,
    canApproveMcp: false,
    ...overrides,
  };
}

describe("connectUrls", () => {
  it("gives Production the customer endpoint and the member connector, signed in by account", () => {
    const urls = connectUrls(context({ memberMcp: "https://mcp.hypequery.com/mcp" }));
    expect(urls.api).toBe(CUSTOMER_ORIGIN);
    expect(urls.apiAuth).toBe("An API key");
    expect(urls.mcp).toBe("https://mcp.hypequery.com/mcp");
    expect(urls.mcpAuth).toBe("Your hypequery account, no key needed");
    expect(urls.modelHref).toBe("/apis");
  });
  it("falls back to this origin's /mcp, and names the customer ID for backend access", () => {
    const urls = connectUrls(context({ accessMode: "backend" }));
    expect(urls.mcp).toBe(`${ORIGIN}/mcp`);
    expect(urls.perCustomer).toBe(true);
    expect(urls.apiAuth).toBe("An API key, and the customer's ID on each request");
  });
  it("serves a draft at its own URLs, ignoring the member connector", () => {
    const draft = { id: "draft-id", name: "Revenue", source: "chat" as const };
    const urls = connectUrls(
      context({ draft, memberMcp: "https://mcp.hypequery.com/mcp", accessMode: "backend" }),
    );
    expect(urls.api).toBe(`${ORIGIN}/api/gateway/acme%3Aanalytics/draft/draft-id`);
    expect(urls.mcp).toBe(`${urls.api}/mcp`);
    expect(urls.apiAuth).toBe("An API key");
    expect(urls.mcpAuth).toBe("An API key");
    expect(connectUrls(context({ draft, canApproveMcp: true })).mcpAuth).toBe(
      "Your hypequery account, or an API key",
    );
  });
});

describe("connectPrompts", () => {
  const labels = (prompts: ReturnType<typeof connectPrompts>) =>
    prompts.options.map((option) => option.label);
  it("offers the chat embed only where the browser can hold a token, and never on a draft", () => {
    const all = [
      "For React",
      "For a server (REST)",
      "For MCP",
      "For Python",
      "For the AI SDK",
      "For the chat embed",
    ];
    for (const accessMode of [null, "jwt", "minted"] as const) {
      const c = context({ accessMode });
      expect(labels(connectPrompts(c, connectUrls(c)))).toEqual(all);
    }
    for (const accessMode of ["backend", "internal"] as const) {
      const c = context({ accessMode });
      expect(labels(connectPrompts(c, connectUrls(c)))).toEqual(all.slice(0, -1));
    }
    const onDraft = context({ accessMode: "jwt", draft: { id: "draft-id" } });
    expect(labels(connectPrompts(onDraft, connectUrls(onDraft)))).toEqual(all.slice(0, -1));
  });
  it("names the URLs it was given, and the draft by name or ID", () => {
    const c = context({ draft: { id: "draft-id" } });
    const urls = connectUrls(c);
    const prompts = connectPrompts(c, urls);
    expect(prompts.default).toContain(`Datasets are served at: ${urls.api}`);
    expect(prompts.default).toContain(`: ${urls.mcp}`);
    expect(prompts.default).toContain("Draft: draft-id");
    // A draft's MCP needs a key unless the viewer can approve OAuth on it.
    const mcp = prompts.options.find((option) => option.label === "For MCP")!.value;
    expect(mcp).toContain("mcp:invoke");
    const production = connectPrompts(context(), connectUrls(context()));
    expect(production.default).not.toContain("Draft:");
    expect(production.options.find((option) => option.label === "For MCP")!.value).toContain(
      "Add no key",
    );
  });
});

describe("connectGuideLine", () => {
  it("has a line for every guide, React's following where the token lives", () => {
    for (const method of CONNECT_METHODS) expect(connectGuideLine(method, null)).toBeTruthy();
    expect(connectGuideLine("react", "jwt")).toBe("Typed hooks, with each user's token.");
    expect(connectGuideLine("react", "backend")).toBe("Typed queries from your app's server.");
    expect(connectGuideLine("react", "internal")).toBe("Typed queries from your app's server.");
    expect(connectGuideLine("mcp", "backend")).toBe("Claude, Cursor and other AI tools.");
  });
});
