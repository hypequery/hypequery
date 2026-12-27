// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TestKeyButton, TEST_KEY_DAYS } from "./test-key-button";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("a test key", () => {
  it("creates a short-lived key and shows a request ready to run, with the customer header", async () => {
    const user = userEvent.setup();
    const fetch = vi.fn(async () =>
      Response.json({ credential: { token: "hqgw_v1_test" } }, { status: 201 }),
    );
    vi.stubGlobal("fetch", fetch);
    render(
      <TestKeyButton
        example={{
          url: "https://acme.hypequery.app/api/analytics/datasets/invoices/query",
          dataset: "invoices",
          measure: "invoice_count",
          scoped: true,
        }}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Create a test key" }));
    const body = JSON.parse(
      String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body),
    );
    expect(body).toEqual({
      label: "Test key",
      roles: [],
      scopes: [],
      tenantAuthority: { kind: "trusted-server" },
      expiresInDays: TEST_KEY_DAYS,
    });
    const request = await screen.findByText(
      (_, element) =>
        element?.tagName === "CODE" && /^curl -X POST/.test(element.textContent ?? ""),
    );
    expect(request.textContent).toContain("Bearer hqgw_v1_test");
    expect(request.textContent).toContain("x-hypequery-tenant-id: <customer-id>");
    expect(screen.getByText(/invoices is customer-scoped/)).toBeTruthy();
  });

  it("adds the scopes it is given, so an MCP client can use the key", async () => {
    const user = userEvent.setup();
    const fetch = vi.fn(async () =>
      Response.json({ credential: { token: "hqgw_v1_test" } }, { status: 201 }),
    );
    vi.stubGlobal("fetch", fetch);
    render(
      <TestKeyButton
        example={{
          url: "https://acme.hypequery.app/api/analytics/datasets/invoices/query",
          dataset: "invoices",
          measure: null,
          scoped: false,
        }}
        scopes={["mcp:invoke"]}
        tryIt={(token) => ({ label: "MCP client configuration", code: `Bearer ${token} for MCP` })}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Create a test key" }));
    const body = JSON.parse(
      String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body),
    );
    expect(body.scopes).toEqual(["mcp:invoke"]);
    expect((await screen.findByText("Bearer hqgw_v1_test for MCP")).textContent).toBeTruthy();
    expect(screen.queryByText(/curl -X POST/)).toBeNull();
  });

  it("asks for the roles and scopes the API needs, and selects a dimension without measures", async () => {
    const user = userEvent.setup();
    const fetch = vi.fn(async () =>
      Response.json({ credential: { token: "hqgw_v1_test" } }, { status: 201 }),
    );
    vi.stubGlobal("fetch", fetch);
    render(
      <TestKeyButton
        example={{
          url: "https://acme.hypequery.app/api/analytics/datasets/regions/query",
          dataset: "regions",
          measure: null,
          dimension: "region",
          scoped: false,
        }}
        roles={["analyst"]}
        scopes={["regions:read"]}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Create a test key" }));
    const body = JSON.parse(
      String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body),
    );
    expect(body).toMatchObject({ roles: ["analyst"], scopes: ["regions:read"] });
    const request = await screen.findByText(
      (_, element) =>
        element?.tagName === "CODE" && /^curl -X POST/.test(element.textContent ?? ""),
    );
    expect(request.textContent).toContain(`{"dimensions":["region"]}`);
  });
});
