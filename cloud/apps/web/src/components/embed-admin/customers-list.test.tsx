// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CustomersList } from "./customers-list";

const mocks = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push }) }));

const acme = { id: "t-1", tenantKey: "acme", displayName: "Acme Corp", enabled: true };
const globex = { id: "t-2", tenantKey: "globex", displayName: "Globex", enabled: false };

const grant = (id: string, tenantKey: string) => ({
  id,
  tenantKey,
  tenantName: null,
  subject: `user-${id}`,
  subjectLabel: null,
  permissionSet: "viewer",
  clientName: "Claude",
  authenticatedAt: "2026-11-01T00:00:00.000Z",
  lastUsedAt: null,
});
const key = (id: string, tenantAuthority: unknown, extra: object = {}) => ({
  id,
  label: `Key ${id}`,
  kind: "server",
  roles: [],
  scopes: [],
  tenantAuthority,
  tokenPrefix: "hq_live_ab",
  createdAt: "2026-11-01T00:00:00.000Z",
  expiresAt: null,
  lastUsedAt: null,
  revokedAt: null,
  ...extra,
});

function api(routes: Record<string, (init?: RequestInit) => [number, unknown]>) {
  return vi.fn(async (url: string, init?: RequestInit) => {
    const route = `${init?.method ?? "GET"} ${url}`;
    const handler = routes[route];
    if (!handler) throw new Error(`unexpected ${route}`);
    const [status, body] = handler(init);
    return new Response(JSON.stringify(body), { status });
  });
}

const reads = {
  "GET /api/embed/tenants": (): [number, unknown] => [200, { tenants: [acme, globex] }],
  "GET /api/embed/settings": (): [number, unknown] => [
    200,
    { settings: { allowedOrigins: [], tenantRegistration: "listed", revision: 1 } },
  ],
  "GET /api/embed/mcp-grants": (): [number, unknown] => [
    200,
    { grants: [grant("g1", "acme"), grant("g2", "acme"), grant("g3", "acme")] },
  ],
  "GET /api/gateway-credentials": (): [number, unknown] => [
    200,
    {
      credentials: [
        key("k1", { kind: "bound", tenants: ["acme"] }),
        key("k2", { kind: "bound", tenants: ["acme"] }, { revokedAt: "2026-11-02T00:00:00.000Z" }),
        key("k3", { kind: "trusted-server" }),
      ],
    },
  ],
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  mocks.push.mockReset();
});

describe("Settings › Customer access › Customers list", () => {
  it("shows each customer's status and how it connects, and filters", async () => {
    vi.stubGlobal("fetch", api(reads));
    const user = userEvent.setup();
    render(<CustomersList canManage canReadKeys canManageAccess apiOrigin={null} />);

    expect(await screen.findByText("Registered customers only")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Change" }).getAttribute("href")).toBe(
      "/settings/customers/setup#customer-access-step-3",
    );
    const acmeRow = (await screen.findByText("Acme Corp")).closest("tr")!;
    // Active bound keys only; a key for any customer isn't counted as Acme's.
    expect(within(acmeRow).getByText("3 MCP users · 1 API key")).toBeTruthy();
    expect(within(acmeRow).getByText("Enabled")).toBeTruthy();
    const globexRow = screen.getByText("Globex").closest("tr")!;
    expect(within(globexRow).getByText("No MCP users or keys")).toBeTruthy();
    expect(within(globexRow).getByText("Disabled")).toBeTruthy();
    expect(screen.getByText("Acme Corp").closest("a")?.getAttribute("href")).toBe(
      "/settings/customers/t-1",
    );

    await user.type(screen.getByLabelText("Search customers"), "glob");
    expect(screen.queryByText("Acme Corp")).toBeNull();
    expect(screen.getByText("Globex")).toBeTruthy();
  });

  it("opens, disables and removes from the row menu, warning what removal deletes", async () => {
    const fetch = api({
      ...reads,
      "PATCH /api/embed/tenants/t-1": () => [200, { tenant: { ...acme, enabled: false } }],
      "DELETE /api/embed/tenants/t-1": () => [200, { deleted: true }],
    });
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    render(<CustomersList canManage canReadKeys={false} apiOrigin={null} />);
    await screen.findByText("Acme Corp");

    await user.click(screen.getByRole("button", { name: "Options for Acme Corp" }));
    await user.click(await screen.findByRole("menuitem", { name: "Open" }));
    expect(mocks.push).toHaveBeenCalledWith("/settings/customers/t-1");

    await user.click(screen.getByRole("button", { name: "Options for Acme Corp" }));
    await user.click(await screen.findByRole("menuitem", { name: "Disable" }));
    await waitFor(() =>
      expect(
        within(screen.getByText("Acme Corp").closest("tr")!).getByText("Disabled"),
      ).toBeTruthy(),
    );

    await user.click(screen.getByRole("button", { name: "Options for Acme Corp" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/chat threads and saved analyses are deleted/)).toBeTruthy();
    expect(within(dialog).getByText(/MCP sign-ins end/)).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Remove customer" }));
    await waitFor(() => expect(screen.queryByText("Acme Corp")).toBeNull());
  });

  it("offers backend sync first and keeps manual entry for a test customer", async () => {
    const fetch = api({
      ...reads,
      "GET /api/embed/tenants": () => [200, { tenants: [] }],
      "POST /api/embed/tenants": (init) => [
        201,
        { tenant: { id: "t-9", enabled: true, ...JSON.parse(String(init?.body)) } },
      ],
    });
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    render(
      <CustomersList canManage canReadKeys={false} apiOrigin="https://orders-1.hypequery.app" />,
    );
    await screen.findByText(/No customers yet/);

    await user.click(screen.getByRole("button", { name: "Sync customers" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/orders-1\.hypequery\.app\/embed\/tenants/)).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Close" }));

    await user.click(screen.getByRole("button", { name: "Add manually" }));
    const manual = await screen.findByRole("dialog");
    await user.type(within(manual).getByLabelText("Customer ID"), "has space");
    await user.type(within(manual).getByLabelText("Name"), "Globex");
    await user.click(within(manual).getByRole("button", { name: "Add customer" }));
    expect(await within(manual).findByText(/Use up to 128 letters/)).toBeTruthy();
    expect(fetch.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);

    await user.clear(within(manual).getByLabelText("Customer ID"));
    await user.type(within(manual).getByLabelText("Customer ID"), "globex");
    await user.click(within(manual).getByRole("button", { name: "Add customer" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByText("Globex")).toBeTruthy();
  });

  it("shows the API's error in the dialog", async () => {
    vi.stubGlobal(
      "fetch",
      api({
        ...reads,
        "POST /api/embed/tenants": () => [
          409,
          { error: "A customer with that ID is already registered." },
        ],
      }),
    );
    const user = userEvent.setup();
    render(<CustomersList canManage canReadKeys={false} apiOrigin={null} />);
    await screen.findByText("Acme Corp");
    await user.click(screen.getByRole("button", { name: "Add manually" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("Customer ID"), "acme");
    await user.type(within(dialog).getByLabelText("Name"), "Acme");
    await user.click(within(dialog).getByRole("button", { name: "Add customer" }));
    expect(
      await within(dialog).findByText("A customer with that ID is already registered."),
    ).toBeTruthy();
  });

  it("is read-only without embed:manage, and doesn't ask for MCP users or keys it can't read", async () => {
    const fetch = api({
      "GET /api/embed/tenants": reads["GET /api/embed/tenants"],
      "GET /api/embed/settings": reads["GET /api/embed/settings"],
    });
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    render(<CustomersList canManage={false} canReadKeys={false} apiOrigin={null} />);
    await screen.findByText("Acme Corp");
    expect(screen.queryByRole("button", { name: "Add manually" })).toBeNull();
    // Registration shows, but only those who can change it get the link.
    expect(await screen.findByText("Registered customers only")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Change" })).toBeNull();
    expect(within(screen.getByText("Acme Corp").closest("tr")!).getByText("—")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Options for Acme Corp" }));
    expect(await screen.findByRole("menuitem", { name: "Open" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Remove" })).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("offers Try again when the list doesn't load", async () => {
    let fail = true;
    vi.stubGlobal(
      "fetch",
      api({
        "GET /api/embed/tenants": () =>
          fail ? [500, { error: "Could not load customers." }] : [200, { tenants: [acme] }],
        "GET /api/embed/settings": reads["GET /api/embed/settings"],
      }),
    );
    const user = userEvent.setup();
    render(<CustomersList canManage={false} canReadKeys={false} apiOrigin={null} />);
    expect(await screen.findByText("Could not load customers.")).toBeTruthy();
    fail = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Acme Corp")).toBeTruthy();
  });
});
