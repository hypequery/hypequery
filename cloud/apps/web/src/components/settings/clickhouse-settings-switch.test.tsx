// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  saved: null as null | { origin: string; host: string; database: string; username: string },
  setReplacing: vi.fn(),
}));
vi.mock("@/components/clickhouse/use-clickhouse-connection", () => ({
  useClickHouseConnection: () => ({
    loadingExisting: false,
    savedConnection: state.saved,
    savedAccess: null,
    replacing: false,
    setReplacing: state.setReplacing,
    setSavedConnection: vi.fn(),
  }),
}));
vi.mock("@/components/uploads/uploaded-files-settings", () => ({
  UploadedFilesSettings: () => <p>uploaded files</p>,
}));
vi.mock("@/components/clickhouse/clickhouse-connection-summary", () => ({
  ClickHouseConnectionSummary: () => <p>summary</p>,
}));
vi.mock("./assistant-sample-settings", () => ({ AssistantSampleSettings: () => null }));
vi.mock("./query-history-panel", () => ({ QueryHistoryPanel: () => null }));

import { ClickHouseSettings } from "./clickhouse-settings";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const uploads = { region: null, limits: {} } as never;

describe("switching connection type in Settings › Connection", () => {
  it("offers an upload project its own ClickHouse, after a confirmation", async () => {
    state.saved = { origin: "upload", host: "h", database: "up_x", username: "up_x" };
    render(<ClickHouseSettings uploads={uploads} />);
    expect(screen.queryByText(/Upload files instead/)).toBeNull();
    await userEvent.click(
      screen.getByRole("button", { name: "Connect your own ClickHouse instead" }),
    );
    expect(screen.getByText(/kept until you delete the files/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Switch" }));
    expect(state.setReplacing).toHaveBeenCalledWith(true);
  });

  it("offers a connected project uploads only where uploads are available", () => {
    state.saved = { origin: "customer", host: "h", database: "analytics", username: "r" };
    const { rerender } = render(<ClickHouseSettings uploads={uploads} />);
    expect(screen.getByRole("button", { name: "Upload files instead" })).toBeTruthy();
    rerender(<ClickHouseSettings uploads={null} />);
    expect(screen.queryByRole("button", { name: "Upload files instead" })).toBeNull();
  });
});
