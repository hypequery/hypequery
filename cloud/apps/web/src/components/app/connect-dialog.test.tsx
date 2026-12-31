// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ConnectDialog } from "./connect-dialog";
import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";
afterEach(cleanup);
it("disables Connect before the first publish without offering integration details", () => {
  render(
    <TooltipProvider>
      <ConnectDialog
        disabled
        customerOrigin="https://acme-production.customers.example.com"
        target={{ project: { currentRevision: null } } as unknown as ProvisionedDeploymentTarget}
      />
    </TooltipProvider>,
  );
  expect(screen.getByRole("button", { name: "Connect" }).hasAttribute("disabled")).toBe(true);
  expect(screen.queryByRole("dialog")).toBeNull();
});

const live = {
  project: {
    id: "project-1",
    name: "Analytics",
    protocolName: "acme:analytics",
    currentRevision: "rev-1",
    endpointSlug: "acme-production",
  },
  target: { project: "acme:analytics", environment: "production" },
} as unknown as ProvisionedDeploymentTarget;

async function openConnect(props: Partial<Parameters<typeof ConnectDialog>[0]> = {}) {
  const user = userEvent.setup();
  render(
    <TooltipProvider>
      <ConnectDialog
        target={live}
        customerOrigin="https://acme-production.customers.example.com"
        {...props}
      />
    </TooltipProvider>,
  );
  await user.click(screen.getByRole("button", { name: "Connect" }));
  return user;
}

describe("Connect", () => {
  it("lays every guide out as a card that opens its docs page in a new window", async () => {
    await openConnect({ accessMode: "jwt" });
    const guides = within(screen.getByRole("region", { name: "Guides" }));
    const href = (name: RegExp) => guides.getByRole("link", { name }).getAttribute("href");
    expect(href(/^React/)).toBe("https://hypequery.com/docs/cloud/react");
    expect(href(/^MCP/)).toBe("https://hypequery.com/docs/cloud/mcp");
    expect(href(/^REST/)).toBe("https://hypequery.com/docs/cloud/rest-api");
    expect(href(/^Python/)).toBe("https://hypequery.com/docs/cloud/python");
    expect(href(/^AI SDK/)).toBe("https://hypequery.com/docs/cloud/ai-sdk");
    expect(href(/^Chat embed/)).toBe("https://hypequery.com/docs/cloud/chat-embed");
    for (const link of guides.getAllByRole("link")) {
      expect(link.getAttribute("target")).toBe("_blank");
      expect(link.textContent).toContain("opens in a new window");
    }
    expect(screen.getByRole("link", { name: /Browse the API/ }).getAttribute("href")).toBe("/apis");
  });

  it("gives the agent prompt in more ways: per way to connect, as a Claude Code command, or opened in Claude, ChatGPT or Cursor", async () => {
    const user = await openConnect({ accessMode: "jwt" });
    expect(screen.getByRole("button", { name: /Copy for your agent/ })).toBeTruthy();
    await user.click(
      screen.getByRole("button", { name: "More ways to give your agent this prompt" }),
    );
    const open = within(screen.getByRole("group", { name: "Open the prompt in" }));
    expect(open.getByRole("link", { name: /^Claude/ }).getAttribute("href")).toMatch(
      /^https:\/\/claude\.ai\/new\?q=/,
    );
    expect(open.getByRole("link", { name: /^ChatGPT/ }).getAttribute("href")).toMatch(
      /^https:\/\/chatgpt\.com\/\?q=/,
    );
    expect(open.getByRole("link", { name: /^Cursor/ }).getAttribute("href")).toMatch(
      /^https:\/\/cursor\.com\/link\/prompt\?text=/,
    );
    for (const name of [
      "For React",
      "For MCP",
      "For Python",
      "For the AI SDK",
      "For the chat embed",
      "As a Claude Code command",
    ])
      expect(screen.getByRole("button", { name })).toBeTruthy();
  });

  it("names the draft its endpoints serve", async () => {
    const id = "00000000-0000-4000-8000-000000000001";
    await openConnect({ draft: { id, name: "Pricing", source: "chat" } });
    expect(screen.getByText(/Only its saved revisions are served/)).toBeTruthy();
  });

  it("offers Customer access until it's done, but not for a draft", async () => {
    const option = /Set up customer access/;
    await openConnect({ accessDone: false });
    expect(screen.getByRole("link", { name: option }).getAttribute("href")).toBe(
      "/settings/customers/setup",
    );
    cleanup();
    await openConnect({ accessDone: true });
    expect(screen.queryByRole("link", { name: option })).toBeNull();
    cleanup();
    const id = "00000000-0000-4000-8000-000000000001";
    await openConnect({ accessDone: false, draft: { id, name: "Pricing", source: "chat" } });
    expect(screen.queryByRole("link", { name: option })).toBeNull();
  });

  it("copies a general prompt, or one for a single way from its menu", async () => {
    const user = await openConnect({ accessMode: "jwt" });
    // After userEvent.setup(), which installs its own clipboard.
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await user.click(screen.getByRole("button", { name: "Copy for your agent" }));
    expect(writeText).toHaveBeenLastCalledWith(expect.stringContaining("First ask me which"));
    await user.click(
      screen.getByRole("button", { name: "More ways to give your agent this prompt" }),
    );
    await user.click(await screen.findByRole("button", { name: /For MCP/ }));
    expect(writeText).toHaveBeenLastCalledWith(expect.stringContaining(".mcp.json"));
  });
});

describe("Connect's endpoints", () => {
  const url = (name: string) =>
    within(screen.getByRole("group", { name })).getByText(/^https?:/).textContent;

  it("leads with Production's REST API and MCP server: what each is for and how to sign in", async () => {
    await openConnect({
      memberMcp: "http://localhost:3000/mcp",
      canManageKeys: true,
    });
    // Production has no version number (decision 0014, amended 2026-11-20).
    expect(screen.getByText("Production")).toBeTruthy();
    expect(screen.getByText(/^These always serve what's published\. /)).toBeTruthy();
    expect(screen.queryByText(/\bv\d+\b/)).toBeNull();
    expect(url("REST API")).toBe("https://acme-production.customers.example.com");
    expect(url("MCP server")).toBe("http://localhost:3000/mcp");
    const api = within(screen.getByRole("group", { name: "REST API" }));
    expect(api.getByText("Your app or server")).toBeTruthy();
    expect(api.getByRole("link", { name: "Create a key" }).getAttribute("href")).toBe(
      "/settings/keys",
    );
    expect(api.getByRole("button", { name: "Copy the REST API URL" })).toBeTruthy();
    const mcp = within(screen.getByRole("group", { name: "MCP server" }));
    // Customers' users have an address of their own, in Customer access.
    expect(mcp.getByText("For your team, in Claude, Cursor and other AI tools")).toBeTruthy();
    expect(mcp.getByText("Your hypequery account, no key needed")).toBeTruthy();
    // No release to choose without a draft; the guides follow.
    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.getByRole("heading", { name: "Guides" })).toBeTruthy();
  });

  it("asks for the customer's ID where each customer sees their own rows, and an Admin for a key", async () => {
    await openConnect({ accessMode: "backend" });
    const api = within(screen.getByRole("group", { name: "REST API" }));
    expect(api.getByText(/the customer's ID on each request/)).toBeTruthy();
    expect(api.getByText("Ask an Admin for one")).toBeTruthy();
    expect(api.queryByRole("link", { name: "Create a key" })).toBeNull();
  });

  it("focuses the dialog on open, not the first copy button, so its tooltip stays closed", async () => {
    const user = await openConnect();
    const dialog = screen.getByRole("dialog");
    expect(document.activeElement).toBe(dialog);
    expect(screen.queryByRole("tooltip")).toBeNull();
    // Keyboard users still reach the copy button first.
    await user.tab();
    expect(document.activeElement).toBe(
      within(screen.getByRole("group", { name: "REST API" })).getByRole("button", {
        name: "Copy the REST API URL",
      }),
    );
  });

  it("shows only the selected draft's endpoints: no Production tab and no guides", async () => {
    const id = "00000000-0000-4000-8000-000000000001";
    await openConnect({
      memberMcp: "http://localhost:3000/mcp",
      draft: { id, name: "Pricing", source: "chat" },
    });
    expect(screen.getByText("Draft · Pricing")).toBeTruthy();
    expect(url("REST API")).toMatch(new RegExp(`/api/gateway/acme%3Aanalytics/draft/${id}$`));
    expect(url("MCP server")).toMatch(new RegExp(`/draft/${id}/mcp$`));
    expect(screen.getByText(/never Production/)).toBeTruthy();
    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Guides" })).toBeNull();
  });
});
