// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useForm } from "react-hook-form";
import { afterEach, describe, expect, it, vi } from "vitest";

const push = vi.hoisted(() => vi.fn());
const state = vi.hoisted(() => ({
  loadingExisting: false,
  savedConnection: null as null | { origin?: string },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/components/onboarding/funnel-tracker", () => ({ trackOnboarding: vi.fn() }));
vi.mock("@/components/uploads/uploads-panel", () => ({ UploadsPanel: () => <p>uploads</p> }));
vi.mock("@/components/uploads/use-uploads", () => ({ useUploads: () => ({ list: null }) }));
vi.mock("@/components/clickhouse/use-clickhouse-connection", () => ({
  useClickHouseConnection: () => ({
    form: useForm({
      defaultValues: { host: "", database: "", databases: [], username: "", password: "" },
    }),
    connection: { status: "idle" },
    connectionIsCurrent: false,
    connected: false,
    selection: { database: "", databases: [] },
    setSelection: vi.fn(),
    grantsCurrent: false,
    saving: false,
    loadingExisting: state.loadingExisting,
    savedConnection: state.savedConnection,
    savedAccess: null,
    replacing: false,
    setReplacing: vi.fn(),
    saveConnection: vi.fn(),
    testConnection: vi.fn(),
  }),
}));

import { ClickHouseOnboarding } from "./clickhouse-onboarding";

const uploads = { enabled: true } as never;

/** Every back control on the Add your data step is the shared one. */
function expectSharedBack() {
  const backs = document.querySelectorAll("[data-onboarding-back]");
  expect(backs).toHaveLength(1);
  expect(screen.getByRole("button", { name: "Back" })).toBe(backs[0]);
}

afterEach(() => {
  state.loadingExisting = false;
  state.savedConnection = null;
  cleanup();
  vi.clearAllMocks();
});

describe("Add your data back control", () => {
  it("is on the choice, returning to the workspace step", async () => {
    render(<ClickHouseOnboarding uploads={uploads} />);
    expectSharedBack();
    await userEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(push).toHaveBeenCalledWith("/onboarding/organisation");
  });

  it("is on the Connect ClickHouse path, returning to the choice", async () => {
    render(<ClickHouseOnboarding uploads={uploads} />);
    await userEvent.click(screen.getByRole("button", { name: /Connect your ClickHouse/ }));
    expect(screen.getByRole("heading", { name: "Connect ClickHouse" })).toBeTruthy();
    expectSharedBack();
    await userEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("heading", { name: "Add your data" })).toBeTruthy();
  });

  it("is on the Upload CSV path, returning to the choice", async () => {
    render(<ClickHouseOnboarding uploads={uploads} initialMode="upload" />);
    expect(screen.getByRole("heading", { name: "Upload CSV files" })).toBeTruthy();
    expectSharedBack();
    await userEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("heading", { name: "Add your data" })).toBeTruthy();
  });

  it("is on Connect ClickHouse when uploads aren't offered, returning to the workspace step", async () => {
    render(<ClickHouseOnboarding uploads={null} />);
    expectSharedBack();
    await userEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(push).toHaveBeenCalledWith("/onboarding/organisation");
  });

  it("is on an upload project's screen, returning to the workspace step it came from", async () => {
    state.savedConnection = { origin: "upload" };
    render(<ClickHouseOnboarding uploads={uploads} savedOrigin="upload" />);
    expect(screen.getByRole("heading", { name: "Upload CSV files" })).toBeTruthy();
    expectSharedBack();
    await userEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(push).toHaveBeenCalledWith("/onboarding/organisation");
  });
});

describe("Add your data loading", () => {
  it("holds the upload screen's shape for an upload project", () => {
    state.loadingExisting = true;
    render(<ClickHouseOnboarding uploads={uploads} savedOrigin="upload" />);
    expect(screen.getByRole("heading", { name: "Upload CSV files" })).toBeTruthy();
    expect(screen.getByRole("status", { name: "Loading files" })).toBeTruthy();
  });

  it("holds the choice's shape for a project with no data yet", () => {
    state.loadingExisting = true;
    render(<ClickHouseOnboarding uploads={uploads} savedOrigin={null} />);
    expect(screen.getByRole("heading", { name: "Add your data" })).toBeTruthy();
    expect(screen.getByRole("status", { name: "Loading form" })).toBeTruthy();
  });
});
