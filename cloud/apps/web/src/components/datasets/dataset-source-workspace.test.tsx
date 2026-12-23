// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { DatasetWorkspace } from "@/lib/datasets/overview";
const mocks = vi.hoisted(() => ({ params: "dataset=orders" }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(mocks.params),
}));
vi.mock("@/components/ui/read-only-code-editor", () => ({
  ReadOnlyCodeEditor: ({ value }: { value: string }) => <pre>{value}</pre>,
}));
vi.mock("@/components/ui/select", () => ({
  Select: ({
    children,
    value,
    onValueChange,
  }: {
    children: ReactNode;
    value: string;
    onValueChange: (value: string) => void;
  }) => (
    <select
      aria-label="Files"
      value={value}
      onChange={(event) => onValueChange(event.target.value)}
    >
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ children, value }: { children: ReactNode; value: string }) => (
    <option value={value}>{children}</option>
  ),
}));
import { DatasetSourceWorkspace } from "./dataset-source-workspace";
// Picking a file only rewrites the URL: no server render (Native History API).
const replaceState = vi.spyOn(window.history, "replaceState").mockImplementation(() => {});
const viewing: NonNullable<DatasetWorkspace["viewing"]> = {
  releaseIdentity: "release-a",
  isLive: true,
  wasActive: true,
  releaseSource: "code",
  datasetNames: [],
  datasets: [],
  source: {
    entrypoint: "cloud.ts",
    revision: { commit: "abc123", branch: "main", dirty: true },
    files: [
      { path: "cloud.ts", byteLength: 21, contents: "export default cloud;" },
      { path: "datasets/orders.ts", byteLength: 25, contents: "export const orders = {};" },
      { path: "logo.bin", byteLength: 1, contents: null },
    ],
  },
};
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  mocks.params = "dataset=orders";
});
it("lists every captured file and pins Production file links to the viewed release", () => {
  render(<DatasetSourceWorkspace viewing={viewing} />);
  expect(screen.getAllByRole("option")).toHaveLength(3);
  expect(screen.getByText(/Reported Git revision/).textContent).toContain(
    "includes uncommitted changes",
  );
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "datasets/orders.ts" } });
  const url = new URL(String(replaceState.mock.calls[0]![2]), "https://cloud.test");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    dataset: "orders",
    file: "datasets/orders.ts",
    deployment: "release-a",
  });
});
it("opens helper files and preserves named draft selection", () => {
  mocks.params = "draft=draft-a&file=datasets%2Forders.ts";
  render(
    <DatasetSourceWorkspace
      viewing={{ ...viewing, draft: { id: "draft-a", name: "revenue", stale: false } }}
      requestedFile="datasets/orders.ts"
    />,
  );
  expect(screen.getByText("export const orders = {};")).toBeTruthy();
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "cloud.ts" } });
  const url = new URL(String(replaceState.mock.calls[0]![2]), "https://cloud.test");
  expect(url.searchParams.get("draft")).toBe("draft-a");
  expect(url.searchParams.get("deployment")).toBeNull();
});
it("falls back for unknown paths and explains binary or missing snapshots", () => {
  const { rerender } = render(
    <DatasetSourceWorkspace viewing={viewing} requestedFile="missing.ts" />,
  );
  expect(screen.getByText("export default cloud;")).toBeTruthy();
  mocks.params = "file=logo.bin";
  rerender(<DatasetSourceWorkspace viewing={viewing} />);
  expect(screen.getByText(/binary file cannot be previewed/)).toBeTruthy();
  rerender(<DatasetSourceWorkspace viewing={{ ...viewing, source: null }} />);
  expect(screen.getByText("Source files were not included with this deployment.")).toBeTruthy();
});
