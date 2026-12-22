import { describe, expect, it } from "vitest";
import {
  backendQuerySnippet,
  browserQuerySnippet,
  expressTokenRouteSnippet,
  nextTokenRouteSnippet,
} from "./token-snippets";

const ORIGIN = "https://acme-prod.hypequery.app";

describe("Customer access snippets", () => {
  it("mints at the customer origin with the key from the server's environment", () => {
    for (const snippet of [
      nextTokenRouteSnippet({ customerOrigin: ORIGIN, permissionSet: "all-datasets" }),
      expressTokenRouteSnippet({ customerOrigin: ORIGIN, permissionSet: "all-datasets" }),
    ]) {
      expect(snippet).toContain(`fetch("${ORIGIN}/embed/tokens"`);
      expect(snippet).toContain("process.env.HYPEQUERY_API_KEY");
      expect(snippet).toContain('permissionSet: "all-datasets"');
      expect(snippet).not.toMatch(/hqgw_/);
    }
  });

  it("names the customer per request from the backend, and sends the user's token from the browser", () => {
    const body = { measures: ["revenue"], limit: 100 };
    const backend = backendQuerySnippet({ customerOrigin: ORIGIN, path: "/q", body });
    expect(backend).toContain('"x-hypequery-tenant-id": customer.id');
    expect(backend).toContain('body: JSON.stringify({ measures: ["revenue"], limit: 100 }),');
    const browser = browserQuerySnippet({
      customerOrigin: ORIGIN,
      path: "/q",
      body,
      getToken: "const token = await getToken();",
    });
    expect(browser.startsWith("const token = await getToken();")).toBe(true);
    expect(browser).not.toContain("HYPEQUERY_API_KEY");
  });
});
