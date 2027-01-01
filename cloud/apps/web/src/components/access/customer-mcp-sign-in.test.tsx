// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { CustomerMcpSignIn } from "./customer-mcp-sign-in";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const CLIENT = {
  issuer: "https://acme.eu.auth0.com/",
  clientId: "abc",
  scopes: ["openid"],
  revision: 3,
};

function server(client: unknown) {
  const calls: { key: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const key = `${init?.method ?? "GET"} ${url}`;
      calls.push({ key, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (key === "GET /api/embed/oidc-client")
        return Response.json({
          client,
          mcpUrl: "https://acme-prod.hypequery.app/mcp",
          redirectUri: "https://acme-prod.hypequery.app/oauth/callback",
        });
      if (key === "PUT /api/embed/oidc-client")
        return Response.json({ client: { ...CLIENT, revision: 1 } });
      if (key === "DELETE /api/embed/oidc-client") return Response.json({ deleted: true });
      throw new Error(`unexpected ${key}`);
    }),
  );
  return calls;
}

describe("customer sign-in for MCP (Setup)", () => {
  it("turns sign-in on with the provider's issuer and client", async () => {
    const calls = server(null);
    const user = userEvent.setup();
    render(<CustomerMcpSignIn canManage />);
    // Off, the MCP URL still shows: server keys naming a customer use it too.
    expect(
      ((await screen.findByLabelText("MCP URL for your customers")) as HTMLInputElement).value,
    ).toBe("https://acme-prod.hypequery.app/mcp");
    expect(screen.queryByLabelText("Identity provider")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Set up" }));
    const dialog = await screen.findByRole("dialog");
    expect((within(dialog).getByLabelText("Redirect URI") as HTMLInputElement).value).toBe(
      "https://acme-prod.hypequery.app/oauth/callback",
    );
    // Pasted, as these usually are; typing a URL key by key is slow under load.
    await user.click(screen.getByLabelText("Issuer"));
    await user.paste(CLIENT.issuer);
    await user.click(screen.getByLabelText("Client ID"));
    await user.paste("abc");
    await user.click(screen.getByLabelText("Client secret"));
    await user.paste("s3cret");
    await user.click(screen.getByRole("button", { name: "Turn on sign-in" }));
    // Saved: the dialog closes and the section says it's on.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByText("On")).toBeTruthy();
    expect(toast.success).toHaveBeenCalledWith("MCP sign-in turned on");
    expect(screen.getByRole("button", { name: "Configure" })).toBeTruthy();
    expect((screen.getByLabelText("MCP URL for your customers") as HTMLInputElement).value).toBe(
      "https://acme-prod.hypequery.app/mcp",
    );
    expect(calls.find((call) => call.key === "PUT /api/embed/oidc-client")?.body).toEqual({
      issuer: CLIENT.issuer,
      clientId: "abc",
      clientSecret: "s3cret",
    });
  });

  it("asks before turning sign-in off, since it disconnects every customer user", async () => {
    const calls = server(CLIENT);
    const user = userEvent.setup();
    render(<CustomerMcpSignIn canManage />);
    await user.click(await screen.findByRole("button", { name: "Turn off" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/signed out on their next MCP call/)).toBeTruthy();
    expect(calls.some((call) => call.key.startsWith("DELETE"))).toBe(false);
    await user.click(
      within(dialog).getByRole("button", { name: "Turn off and disconnect everyone" }),
    );
    await waitFor(() => expect(screen.getByRole("button", { name: "Set up" })).toBeTruthy());
    expect(toast.success).toHaveBeenCalledWith("MCP sign-in turned off");
    expect(calls.some((call) => call.key === "DELETE /api/embed/oidc-client")).toBe(true);
  });

  it("is read-only without embed:manage", async () => {
    server(CLIENT);
    const user = userEvent.setup();
    render(<CustomerMcpSignIn canManage={false} />);
    await user.click(await screen.findByRole("button", { name: "View" }));
    const dialog = await screen.findByRole("dialog");
    expect((within(dialog).getByLabelText("Issuer") as HTMLInputElement).disabled).toBe(true);
    expect(within(dialog).queryByRole("button", { name: "Save" })).toBeNull();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("button", { name: "Turn off" })).toBeNull();
  });

  it("offers Try again when the settings don't load", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ error: "Could not load." }, { status: 500 })),
    );
    render(<CustomerMcpSignIn canManage />);
    expect(await screen.findByText("Could not load.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});
