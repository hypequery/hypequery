// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CustomerDetail } from "./customer-detail";

const mocks = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push }) }));

const acme = { id: "t-1", tenantKey: "acme", displayName: "Acme Corp", enabled: true };
const grant = (id: string, subject: string, tenantKey = "acme") => ({
  id,
  tenantKey,
  tenantName: "Acme Corp",
  subject,
  subjectLabel: subject,
  permissionSet: "viewer",
  clientName: "Claude",
  authenticatedAt: "2026-11-01T00:00:00.000Z",
  lastUsedAt: null,
});
const key = (id: string, label: string, tenantAuthority: unknown) => ({
  id,
  label,
  kind: "server",
  roles: [],
  scopes: ["mcp:invoke"],
  tenantAuthority,
  tokenPrefix: `hq_${id}`,
  createdAt: "2026-11-01T00:00:00.000Z",
  expiresAt: null,
  lastUsedAt: null,
  revokedAt: null,
});

type Answer = unknown | ((init?: RequestInit) => unknown | Promise<unknown>);
function server(routes: Record<string, Answer>) {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const route = `${init?.method ?? "GET"} ${url}`;
      calls.push(route);
      if (!(route in routes)) throw new Error(`unexpected ${route}`);
      const answer = routes[route];
      const body = typeof answer === "function" ? await answer(init) : answer;
      return body instanceof Response ? body : Response.json(body);
    }),
  );
  return calls;
}

const reads = {
  "GET /api/embed/tenants/t-1": { tenant: acme },
  "GET /api/embed/mcp-grants": {
    grants: [
      grant("g1", "ana@acme.com"),
      grant("g2", "ben@acme.com"),
      grant("g9", "gil", "globex"),
    ],
  },
  "GET /api/gateway-credentials": {
    credentials: [
      key("k1", "Acme reporting", { kind: "bound", tenants: ["acme"] }),
      key("k2", "Globex sync", { kind: "bound", tenants: ["globex"] }),
      key("k3", "Backend", { kind: "trusted-server" }),
    ],
  },
  "GET /api/embed/tenant-limits": {
    limits: { requestsPerMinute: 120, dailyExecutions: null, chatTokensPerMonth: null },
    defaults: { requestsPerMinute: 60, dailyExecutions: 10000, chatTokensPerMonth: 500000 },
  },
  "GET /api/embed/tenants/t-1/context": { note: "Acme calls its regions territories." },
  "GET /api/embed/tenants/t-1/users": {
    users: [
      {
        subject: "user_ana",
        label: "ana@acme.com",
        lastActiveAt: "2026-12-01T10:00:00.000Z",
        messagesToday: 3,
        messagesLast30Days: 41,
        chats: 5,
        dashboards: 2,
        mcpConnections: 1,
      },
      {
        subject: "user_ben",
        label: null,
        lastActiveAt: "2026-11-20T10:00:00.000Z",
        messagesToday: 0,
        messagesLast30Days: 7,
        chats: 1,
        dashboards: 0,
        mcpConnections: 0,
      },
    ],
  },
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  mocks.push.mockReset();
});

describe("a customer's page in Settings › Customer access › Customers", () => {
  it("shows its MCP users, the keys bound to it, its limits and the assistant's note", async () => {
    server(reads);
    render(<CustomerDetail customerId="t-1" canManage canReadKeys />);
    expect(await screen.findByRole("heading", { name: "Acme Corp" })).toBeTruthy();

    // Only Acme's MCP users, not Globex's.
    const mcp = await screen.findByRole("region", { name: "MCP users" });
    expect(await within(mcp).findByText("ana@acme.com")).toBeTruthy();
    expect(within(mcp).getByText("ben@acme.com")).toBeTruthy();
    expect(screen.queryByText("gil")).toBeNull();

    expect(await screen.findByText("Acme reporting")).toBeTruthy();
    expect(screen.queryByText("Globex sync")).toBeNull();
    expect(screen.getByText(/1 other key acts for any customer, Acme Corp included/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open Keys" }).getAttribute("href")).toBe(
      "/settings/keys",
    );

    const limits = screen.getByRole("region", { name: "Limits" });
    expect(await within(limits).findByText("120")).toBeTruthy();
    expect(within(limits).getByText("10,000")).toBeTruthy();
    expect(within(limits).getAllByText("(default)")).toHaveLength(2);

    expect(await screen.findByText("Acme calls its regions territories.")).toBeTruthy();
  });

  it("ends one connection, or all of them, after confirming; only the latest list is shown", async () => {
    const lists: ((grants: unknown[]) => void)[] = [];
    server({
      ...reads,
      "GET /api/embed/mcp-grants": () =>
        new Promise((done) => lists.push((grants) => done({ grants }))),
      "DELETE /api/embed/mcp-grants/g1": { revoked: true },
      "DELETE /api/embed/mcp-grants?tenantKey=acme": { revoked: 1 },
    });
    const user = userEvent.setup();
    render(<CustomerDetail customerId="t-1" canManage canReadKeys={false} />);
    await screen.findByRole("heading", { name: "Acme Corp" });
    await waitFor(() => expect(lists).toHaveLength(1));
    await act(async () => lists[0]!([grant("g1", "ana"), grant("g2", "ben")]));

    await user.click(screen.getByRole("button", { name: "Options for ana" }));
    await user.click(await screen.findByRole("menuitem", { name: "End connection" }));
    let dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("End ana's connection?")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "End connection" }));
    await waitFor(() => expect(lists).toHaveLength(2));
    await act(async () => lists[1]!([grant("g2", "ben")]));
    expect(screen.queryByText("ana")).toBeNull();

    await user.click(screen.getByRole("button", { name: "End all" }));
    dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/Every Acme Corp user is signed out of MCP/)).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "End all" }));
    await waitFor(() => expect(lists).toHaveLength(3));
    await act(async () => lists[2]!([]));
    expect(screen.getByText(/None of Acme Corp's users are signed in to MCP/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Access setup" }).getAttribute("href")).toBe(
      "/settings/customers/setup#customer-mcp-sign-in-heading",
    );
  });

  it("removes the customer after the accurate warning, then returns to the list", async () => {
    const calls = server({ ...reads, "DELETE /api/embed/tenants/t-1": { deleted: true } });
    const user = userEvent.setup();
    render(<CustomerDetail customerId="t-1" canManage canReadKeys={false} />);
    const danger = await screen.findByRole("region", { name: "Danger zone" });
    await user.click(within(danger).getByRole("button", { name: "Remove" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/chat threads and saved analyses are deleted/)).toBeTruthy();
    expect(within(dialog).getByText(/can't be undone/)).toBeTruthy();
    expect(calls).not.toContain("DELETE /api/embed/tenants/t-1");
    await user.click(within(dialog).getByRole("button", { name: "Remove customer" }));
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/settings/customers"));
    expect(calls).toContain("DELETE /api/embed/tenants/t-1");
  });

  it("disables the customer after confirming", async () => {
    server({
      ...reads,
      "PATCH /api/embed/tenants/t-1": { tenant: { ...acme, enabled: false } },
    });
    const user = userEvent.setup();
    render(<CustomerDetail customerId="t-1" canManage canReadKeys={false} />);
    const danger = await screen.findByRole("region", { name: "Danger zone" });
    await user.click(within(danger).getByRole("button", { name: "Disable" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Disable customer" }));
    await waitFor(() =>
      expect(within(danger).getByRole("button", { name: "Enable" })).toBeTruthy(),
    );
  });

  it("is read-only without embed:manage: no MCP users list, keys or danger zone", async () => {
    const calls = server(reads);
    render(<CustomerDetail customerId="t-1" canManage={false} canReadKeys={false} />);
    await screen.findByRole("heading", { name: "Acme Corp" });
    expect(
      screen.getByText(/Ask an organisation owner or admin to see who's connected/),
    ).toBeTruthy();
    expect(
      screen.getByText(/Ask an organisation owner or admin to see this project's keys/),
    ).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Danger zone" })).toBeNull();
    await screen.findByText("Acme calls its regions territories.");
    expect(calls).not.toContain("GET /api/embed/mcp-grants");
    expect(calls).not.toContain("GET /api/embed/tenants/t-1/users");
    expect(
      screen.getByText(/Ask an organisation owner or admin to see this customer's users/),
    ).toBeTruthy();
    expect(calls).not.toContain("GET /api/gateway-credentials");
  });

  it("lists the customer's users with what they've done, by the ID your app sends", async () => {
    server(reads);
    render(<CustomerDetail customerId="t-1" canManage canReadKeys />);
    const section = await screen.findByRole("region", { name: "Users" });
    const table = await within(section).findByRole("table", { name: "Users" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringMatching(/ana@acme\.comuser_ana.*3 · 41.*5.*2.*Connected/),
      expect.stringMatching(/user_ben.*— · 7.*1.*—.*—/),
    ]);
  });

  it("says when the customer isn't there, with a way back", async () => {
    server({
      "GET /api/embed/tenants/t-1": Response.json(
        { error: "Customer not found." },
        { status: 404 },
      ),
    });
    render(<CustomerDetail customerId="t-1" canManage canReadKeys />);
    expect(await screen.findByText("Customer not found.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "All customers" }).getAttribute("href")).toBe(
      "/settings/customers",
    );
  });
});
