// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { KeyPolicy } from "@/lib/gateway-credentials/key-policy";
import { KeysWorkspace } from "./keys-workspace";
import { CreateKeyDialog } from "./create-key-dialog";
import { keysApi } from "./keys-api";

vi.mock("./keys-api", () => ({
  keysApi: {
    apiKeys: vi.fn(),
    deployKeys: vi.fn(),
    signingKeys: vi.fn(),
    createApiKey: vi.fn(),
    createDeployKey: vi.fn(),
    createSigningKey: vi.fn(),
    revoke: vi.fn(),
  },
}));

// Radix measures itself and scrolls items into view; jsdom has neither.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= () => {};
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.releasePointerCapture ??= () => {};

const api = vi.mocked(keysApi);
const future = new Date(Date.now() + 60 * 86_400_000).toISOString();

beforeEach(() => {
  vi.clearAllMocks();
  api.apiKeys.mockResolvedValue([
    {
      id: "a1",
      label: "Prod backend",
      kind: "server",
      roles: [],
      scopes: ["mcp:invoke"],
      tenantAuthority: { kind: "trusted-server" },
      tokenPrefix: "hqgw_v1_abc…",
      createdAt: "2026-11-01T00:00:00Z",
      expiresAt: future,
      lastUsedAt: null,
      revokedAt: null,
    },
  ]);
  api.deployKeys.mockResolvedValue([
    {
      id: "d1",
      label: "GitHub Actions",
      scope: "deploy:submit",
      tokenPrefix: "hqdp_v1_xyz…",
      createdAt: "2026-11-02T00:00:00Z",
      expiresAt: future,
      lastUsedAt: null,
      revokedAt: null,
    },
  ]);
  api.signingKeys.mockResolvedValue([
    {
      id: "s1",
      kid: "k_signing",
      label: "Agent tokens",
      createdAt: "2026-11-03T00:00:00Z",
      revokedAt: null,
    },
  ]);
  api.revoke.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe("KeysWorkspace", () => {
  it("lists API, deploy and signing keys in one table", async () => {
    render(<KeysWorkspace signing={{ canManage: true }} />);
    expect(await screen.findByText("Prod backend")).toBeTruthy();
    expect(screen.getByText("GitHub Actions")).toBeTruthy();
    expect(screen.getByText("Agent tokens")).toBeTruthy();
    expect(screen.getByText("Any customer · MCP")).toBeTruthy();
  });

  it("leaves signing keys out for members who can't see customer access", async () => {
    render(<KeysWorkspace signing={null} />);
    await screen.findByText("Prod backend");
    expect(api.signingKeys).not.toHaveBeenCalled();
    expect(screen.queryByText("Agent tokens")).toBeNull();
  });

  it("revokes only after a confirmation", async () => {
    const user = userEvent.setup();
    render(<KeysWorkspace signing={{ canManage: true }} />);
    await screen.findByText("Prod backend");
    await user.click(screen.getByRole("button", { name: "Options for GitHub Actions" }));
    await user.click(await screen.findByRole("menuitem", { name: /Revoke/ }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/stop working straight away/)).toBeTruthy();
    expect(api.revoke).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Revoke" }));
    await waitFor(() => expect(api.revoke).toHaveBeenCalledWith("deploy", "d1"));
  });
});

const policy: KeyPolicy = {
  datasets: [
    { name: "orders", public: false, roles: [], scopes: [], customerScoped: true },
    { name: "revenue", public: false, roles: ["finance"], scopes: [], customerScoped: false },
  ],
  roles: ["finance"],
  scopes: [],
};

describe("CreateKeyDialog", () => {
  it("offers the release's roles, says what they leave out, and creates an MCP key for specific customers", async () => {
    const user = userEvent.setup();
    api.createApiKey.mockResolvedValue({
      id: "a2",
      label: "Acme",
      kind: "server",
      roles: ["finance"],
      scopes: ["mcp:invoke"],
      tenantAuthority: { kind: "bound", tenants: ["acme"] },
      tokenPrefix: "hqgw_v1_new…",
      createdAt: "2026-11-20T00:00:00Z",
      expiresAt: future,
      lastUsedAt: null,
      revokedAt: null,
      token: "hqgw_v1_new_secret",
    });
    const onCreated = vi.fn();
    render(
      <CreateKeyDialog
        open
        onOpenChange={() => {}}
        types={["api", "deploy"]}
        policy={policy}
        example={null}
        onCreated={onCreated}
      />,
    );
    await user.type(screen.getByRole("textbox", { name: "Name" }), "Acme");
    // Only what the roles leave out is listed.
    expect(screen.getByText(/Can't call 1 of 2 datasets/)).toBeTruthy();
    expect(screen.getByText(/needs role finance/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Roles" }));
    await user.click(await screen.findByRole("checkbox", { name: "finance" }));
    await user.keyboard("{Escape}");
    expect(screen.queryByText(/Can't call/)).toBeNull();

    // Customers are picked, or an ID not seen yet typed in, not a comma-separated list.
    await user.click(screen.getByRole("combobox", { name: "Customers" }));
    await user.click(await screen.findByRole("option", { name: "Only specific customers" }));
    await user.click(screen.getByRole("button", { name: "Customer IDs" }));
    await user.type(
      await screen.findByRole("textbox", { name: "Search customers" }),
      "acme{Enter}",
    );
    await user.keyboard("{Escape}");
    // MCP is a scope like any other, not a separate checkbox.
    await user.click(screen.getByRole("button", { name: "Scopes" }));
    await user.click(await screen.findByRole("checkbox", { name: /Use with MCP/ }));
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Create key" }));

    await waitFor(() => expect(api.createApiKey).toHaveBeenCalled());
    expect(api.createApiKey.mock.calls[0]![0]).toEqual({
      label: "Acme",
      roles: ["finance"],
      scopes: ["mcp:invoke"],
      tenantAuthority: { kind: "bound", tenants: ["acme"] },
      expiresInDays: 90,
    });
    expect(await screen.findByText("hqgw_v1_new_secret")).toBeTruthy();
    expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ id: "a2", type: "api" }));
  });

  it("creates a deploy key from a name alone", async () => {
    const user = userEvent.setup();
    api.createDeployKey.mockResolvedValue({
      id: "d2",
      label: "CI",
      scope: "deploy:submit",
      tokenPrefix: "hqdp_v1_new…",
      createdAt: "2026-11-20T00:00:00Z",
      expiresAt: future,
      lastUsedAt: null,
      revokedAt: null,
      token: "hqdp_secret",
    });
    render(
      <CreateKeyDialog
        open
        onOpenChange={() => {}}
        types={["api", "deploy"]}
        policy={null}
        example={null}
        onCreated={() => {}}
      />,
    );
    await user.click(screen.getByRole("combobox", { name: "Type" }));
    await user.click(await screen.findByRole("option", { name: "Deploy key" }));
    expect(screen.queryByRole("combobox", { name: "Customers" })).toBeNull();
    await user.type(screen.getByRole("textbox", { name: "Name" }), "CI");
    await user.click(screen.getByRole("button", { name: "Create key" }));
    await waitFor(() => expect(api.createDeployKey).toHaveBeenCalledWith("CI"));
    expect(await screen.findByText("hqdp_secret")).toBeTruthy();
  });
});
