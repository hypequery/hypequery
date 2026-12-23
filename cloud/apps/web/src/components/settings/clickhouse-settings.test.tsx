// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
const toast = vi.hoisted(() => ({ success: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
import { ClickHouseSettings } from "./clickhouse-settings";

const saved = {
  host: "https://ch.example.com:8443",
  database: "analytics",
  databases: ["analytics", "crm"],
  username: "reader",
  verifiedAt: "2026-10-19T10:00:00.000Z",
};
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const listing = {
  ok: true,
  databases: [
    { name: "analytics", tables: 12 },
    { name: "crm", tables: 3 },
    { name: "default", tables: 0 },
  ],
  currentDatabase: "default",
};

function stubApi(existing: typeof saved | null, test: object = { ok: true }) {
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/clickhouse/connection" && !init?.method)
      return existing
        ? Response.json({ connection: existing })
        : Response.json({ error: "No ClickHouse connection has been saved." }, { status: 404 });
    if (url === "/api/clickhouse/connection/access") return Response.json({});
    if (url === "/api/clickhouse/test") return Response.json(test);
    if (url === "/api/clickhouse/connection" && init?.method === "POST")
      return Response.json({
        connection: { ...saved, ...JSON.parse(String(init.body)), password: undefined },
      });
    throw new Error(`Unexpected ${url}`);
  });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}

it("shows the saved connection without an onboarding Continue and replaces it after a test", async () => {
  const fetcher = stubApi(saved);
  const user = userEvent.setup();
  render(<ClickHouseSettings />);
  expect(await screen.findByText("analytics")).toBeTruthy();
  expect(screen.getByText("Other databases")).toBeTruthy();
  expect(screen.getByText("crm")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Continue/ })).toBeNull();

  await user.click(screen.getByRole("button", { name: "Change connection" }));
  const save = screen.getByRole("button", { name: "Save connection" }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  await user.type(screen.getByLabelText("Password"), "secret");
  await user.click(screen.getByRole("button", { name: "Test connection" }));
  await vi.waitFor(() => expect(save.disabled).toBe(false));
  await user.click(save);

  expect(await screen.findByRole("button", { name: "Change connection" })).toBeTruthy();
  expect(toast.success).toHaveBeenCalledWith("Connection saved");
  const post = fetcher.mock.calls.find(
    ([url, init]) => url === "/api/clickhouse/connection" && init?.method === "POST",
  );
  expect(JSON.parse(String(post![1]!.body))).toMatchObject({
    password: "secret",
    database: "analytics",
    databases: ["analytics", "crm"],
  });
  // The saved databases were sent with the test, so their grants were checked.
  const test = fetcher.mock.calls.find(([url]) => url === "/api/clickhouse/test");
  expect(JSON.parse(String(test![1]!.body))).toMatchObject({ databases: ["analytics", "crm"] });
});

it("pre-fills no database and saves only what the user chose from the list", async () => {
  const fetcher = stubApi(null, listing);
  const user = userEvent.setup();
  render(<ClickHouseSettings />);
  expect(await screen.findByRole("button", { name: "Save connection" })).toBeTruthy();
  expect(screen.queryByLabelText("Database")).toBeNull();

  await user.type(screen.getByLabelText("Host"), "https://ch.example.com:8443");
  await user.type(screen.getByLabelText("Password"), "secret");
  await user.click(screen.getByRole("button", { name: "Test connection" }));
  const test = fetcher.mock.calls.find(([url]) => url === "/api/clickhouse/test");
  expect(JSON.parse(String(test![1]!.body))).toMatchObject({ database: "", databases: [] });

  // The server default (`default`) has no tables: nothing is chosen for the user.
  expect(await screen.findByText("Choose at least one database.")).toBeTruthy();
  expect(screen.getByText("12 tables")).toBeTruthy();
  const save = screen.getByRole("button", { name: "Save connection" }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);

  await user.click(screen.getByLabelText(/crm/));
  await user.click(screen.getByLabelText(/analytics/));
  expect(screen.getByText(/2 databases, 15 tables/)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Make default" }));
  expect(save.disabled).toBe(false);
  await user.click(save);

  await vi.waitFor(() => expect(toast.success).toHaveBeenCalled());
  const post = fetcher.mock.calls.find(
    ([url, init]) => url === "/api/clickhouse/connection" && init?.method === "POST",
  );
  expect(JSON.parse(String(post![1]!.body))).toMatchObject({
    database: "analytics",
    databases: ["analytics", "crm"],
  });
});

it("offers the form with no Back when nothing is saved", async () => {
  stubApi(null);
  render(<ClickHouseSettings />);
  expect(await screen.findByRole("button", { name: "Save connection" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Back|Cancel/ })).toBeNull();
});

it("offers one's own ClickHouse again once the first uploaded file has loaded", async () => {
  let loaded = false;
  let connection: object | null = { ...saved, origin: "customer" };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url === "/api/clickhouse/connection")
        return connection
          ? Response.json({ connection })
          : Response.json({ error: "No connection" }, { status: 404 });
      if (url === "/api/clickhouse/connection/switch-to-uploads") {
        connection = null;
        return Response.json({ switched: true });
      }
      if (url === "/api/uploads") {
        if (loaded) connection = { ...saved, origin: "upload" };
        return Response.json({ uploads: [], connected: loaded });
      }
      return Response.json({});
    }),
  );
  const user = userEvent.setup();
  const uploads = { region: null, limits: {} } as never;
  const view = render(<ClickHouseSettings uploads={uploads} />);
  await user.click(await screen.findByRole("button", { name: "Upload files instead" }));
  loaded = true;
  await user.click(screen.getByRole("button", { name: "Switch" }));
  expect(
    await screen.findByRole("button", { name: "Connect your own ClickHouse instead" }),
  ).toBeTruthy();
  view.unmount();
});
