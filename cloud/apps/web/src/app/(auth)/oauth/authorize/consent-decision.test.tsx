// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { McpAuthorizeClient } from "./authorize-client";
import { ConnectorAuthorizeClient } from "./connector-authorize-client";

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const APPROVED = "claude://claude.ai/mcp-auth-callback/sdk?code=abc&state=xyz";
const DENIED = "claude://claude.ai/mcp-auth-callback/sdk?error=access_denied&state=xyz";

const FORMS = [
  {
    name: "member connector",
    endpoint: "/api/oauth/connector",
    show: () =>
      render(
        <ConnectorAuthorizeClient
          email="ada@acme.test"
          clientName="Claude Code"
          redirectHost="claude.ai"
          organizationName="Acme"
          scopes={["data:read"]}
          oauthQuery="client_id=c1&sig=s"
          footer={<p>Find your company</p>}
        />,
      ),
    // Any member approves the connector as it is.
    choose: async () => {},
  },
  {
    name: "project MCP",
    endpoint: "/api/oauth/authorize",
    show: () =>
      render(
        <McpAuthorizeClient
          email="ada@acme.test"
          clientName="Claude Code"
          redirectHost="claude.ai"
          project="acme-prod"
          oauthQuery="client_id=c1&sig=s"
        />,
      ),
    // Approving needs a customer choice first.
    choose: async (user: ReturnType<typeof userEvent.setup>) =>
      user.click(screen.getByRole("radio", { name: /Internal data only/ })),
  },
] as const;

/** Answers the decision request, and records where the page was sent. */
function server(endpoint: string, answer: () => Response) {
  const decisions: { accept: boolean }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/oauth/authorize/tenants") return Response.json({ tenants: [] });
      if (url !== endpoint) throw new Error(`unexpected ${url}`);
      decisions.push(JSON.parse(String(init?.body)));
      return answer();
    }),
  );
  const assign = vi.fn();
  vi.stubGlobal("location", { href: "https://app.hypequery.com/oauth/authorize", assign });
  return { decisions, assign };
}

describe.each(FORMS)("$name consent", ({ endpoint, show, choose }) => {
  it("shows the client as connected once approval is handed to a desktop app", async () => {
    const { decisions, assign } = server(endpoint, () => Response.json({ redirectTo: APPROVED }));
    const user = userEvent.setup();
    show();
    await choose(user);
    await user.click(screen.getByRole("button", { name: "Approve" }));

    expect(await screen.findByRole("heading", { name: "Claude Code is connected" })).toBeTruthy();
    expect(screen.getByText("You can close this tab and go back to Claude Code.")).toBeTruthy();
    expect(decisions).toMatchObject([{ accept: true }]);
    expect(assign).toHaveBeenCalledExactlyOnceWith(APPROVED);
    // The same address again, for a browser that blocked the first hand-off.
    const reopen = screen.getByRole("link", { name: "Open Claude Code" });
    expect(reopen.getAttribute("href")).toBe(APPROVED);
    // The form and what sat under it are gone, so nothing reads as still in progress.
    expect(screen.queryByRole("button", { name: /Approve|Connecting|Deny/ })).toBeNull();
    expect(screen.queryByText("Find your company")).toBeNull();
  });

  it("says nothing was connected once a denial is handed to a desktop app", async () => {
    const { decisions, assign } = server(endpoint, () => Response.json({ redirectTo: DENIED }));
    const user = userEvent.setup();
    show();
    await user.click(screen.getByRole("button", { name: "Deny" }));

    expect(await screen.findByRole("heading", { name: "Nothing was connected" })).toBeTruthy();
    expect(
      screen.getByText("Claude Code was not given access. You can close this tab."),
    ).toBeTruthy();
    expect(decisions).toMatchObject([{ accept: false }]);
    expect(assign).toHaveBeenCalledExactlyOnceWith(DENIED);
    const reopen = screen.getByRole("link", { name: "Return to Claude Code" });
    expect(reopen.getAttribute("href")).toBe(DENIED);
    expect(screen.queryByRole("button", { name: /Approve|Connecting|Deny/ })).toBeNull();
  });

  it("follows a web redirect and stays busy until the page is replaced", async () => {
    const callback = "https://claude.ai/api/mcp/auth_callback?code=abc&state=xyz";
    const { assign } = server(endpoint, () => Response.json({ redirectTo: callback }));
    const user = userEvent.setup();
    show();
    await choose(user);
    await user.click(screen.getByRole("button", { name: "Approve" }));

    await vi.waitFor(() => expect(assign).toHaveBeenCalledExactlyOnceWith(callback));
    const approve = screen.getByRole("button", { name: "Connecting…" }) as HTMLButtonElement;
    expect(approve.disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Deny" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("heading", { name: /connected/ })).toBeNull();
  });

  it("follows a local app's loopback redirect the same way", async () => {
    const callback = "http://127.0.0.1:63473/callback?code=abc&state=xyz";
    const { assign } = server(endpoint, () => Response.json({ redirectTo: callback }));
    const user = userEvent.setup();
    show();
    await choose(user);
    await user.click(screen.getByRole("button", { name: "Approve" }));

    await vi.waitFor(() => expect(assign).toHaveBeenCalledExactlyOnceWith(callback));
    expect(screen.getByRole("button", { name: "Connecting…" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: /connected/ })).toBeNull();
  });

  it("shows a refused decision and lets the person try again", async () => {
    const { assign } = server(endpoint, () =>
      Response.json({ error: "The authorization request expired." }, { status: 400 }),
    );
    const user = userEvent.setup();
    show();
    await choose(user);
    await user.click(screen.getByRole("button", { name: "Approve" }));

    expect(await screen.findByText("The authorization request expired.")).toBeTruthy();
    expect(assign).not.toHaveBeenCalled();
    expect((screen.getByRole("button", { name: "Approve" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
    expect(screen.queryByRole("heading", { name: /connected/ })).toBeNull();
  });
});
