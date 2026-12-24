// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { UNREACHABLE } from "@/lib/client/fetch";
import { RequestRunner } from "./request-runner";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const endpoint = (hasTenant: boolean) =>
  ({
    key: "dataset:invoices",
    name: "invoices",
    path: "/api/analytics/datasets/invoices/query",
    method: "POST",
    hasInput: true,
    hasTenant,
    executable: true,
    requiresGatewayCredential: true,
    responseFields: [],
  }) as never;

describe("trying an API in the app", () => {
  it("runs an authenticated API as the signed-in member", () => {
    render(
      <RequestRunner
        endpoint={endpoint(false)}
        basePath="/api/gateway/p/e/execute"
        input="{}"
        onInputChange={() => {}}
      />,
    );
    expect(screen.getByRole("button", { name: /Send request/ }).hasAttribute("disabled")).toBe(
      false,
    );
  });

  it("asks for a customer on a customer-scoped API and sends it as the header", async () => {
    const user = userEvent.setup();
    const fetch = vi.fn(async () => Response.json({ rows: [] }));
    vi.stubGlobal("fetch", fetch);
    render(
      <RequestRunner
        endpoint={endpoint(true)}
        basePath="/api/gateway/p/e/execute"
        input="{}"
        onInputChange={() => {}}
        canTestAsCustomer
      />,
    );
    const send = screen.getByRole("button", { name: /Send request/ });
    expect(send.hasAttribute("disabled")).toBe(true);
    // The field says it's required; no second notice repeats it.
    expect(screen.queryByText(/enter a customer ID/)).toBeNull();
    await user.type(screen.getByRole("textbox", { name: "Customer ID" }), "acme");
    await user.click(send);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    const init = (fetch.mock.calls[0] as unknown as [URL, RequestInit])[1];
    expect((init.headers as Record<string, string>)["x-hypequery-tenant-id"]).toBe("acme");
  });

  it("explains a customer-scoped API to members who can't test as a customer", () => {
    render(
      <RequestRunner endpoint={endpoint(true)} basePath="/x" input="{}" onInputChange={() => {}} />,
    );
    expect(screen.queryByRole("textbox", { name: "Customer ID" })).toBeNull();
    expect(screen.getByText(/An Admin can try it here as a customer/)).toBeTruthy();
  });

  it("says when hypequery can't be reached, in place of the browser's words", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    render(
      <RequestRunner
        endpoint={endpoint(false)}
        basePath="/api/gateway/p/e/execute"
        input="{}"
        onInputChange={() => {}}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: /Send request/ }));
    expect((await screen.findByRole("alert")).textContent).toContain(UNREACHABLE);
  });
});
