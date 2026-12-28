// @vitest-environment jsdom
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { DraftWorkingCopy } from "@/components/semantic-draft/use-draft-working-copy";
import {
  semanticsContract,
  semanticsSchema,
} from "@hypequery/onboard-engine/testing/column-semantics-fixture";
vi.mock("@/components/ui/select", () => ({
  Select: ({
    children,
    onValueChange,
    ...props
  }: {
    children?: ReactNode;
    onValueChange: (value: string) => void;
    value?: string;
    disabled?: boolean;
  }) => (
    <select {...props} onChange={(event) => onValueChange(event.target.value)}>
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children?: ReactNode }) => <>{children}</>,
  SelectItem: ({ children, ...props }: { children?: ReactNode; value: string }) => (
    <option {...props}>{children}</option>
  ),
}));
import { ColumnSemanticsPanel } from "./column-semantics-panel";
function model() {
  return {
    state: {
      draft: semanticsContract,
      schema: semanticsSchema,
      deploymentDraftId: "draft-id",
      revision: 7,
    },
    reload: vi.fn(async () => {}),
    busy: false,
    readOnly: false,
  } as unknown as DraftWorkingCopy;
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
describe("column review controls", () => {
  it("records a reviewer unit binding alongside the exact draft revision and reloads after persistence", async () => {
    const source = model(),
      fetch = vi.fn(async () => Response.json({ revision: 8 }));
    vi.stubGlobal("fetch", fetch);
    render(<ColumnSemanticsPanel model={source} />);
    fireEvent.change(screen.getByRole("combobox"), {
      target: { value: "currency" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Review columns" }));
    await waitFor(() => expect(source.reload).toHaveBeenCalled());
    expect(fetch).toHaveBeenCalledWith(
      "/api/semantic-draft/column-semantics",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          revision: 7,
          tables: ["sales"],
          unitBindings: [{ dataset: "sales", measure: "revenue", column: "currency" }],
        }),
      }),
    );
  });
  it("retains a local binding after a conflict and explains recovery", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          { error: "This draft changed. Reload before reviewing columns." },
          { status: 409 },
        ),
      ),
    );
    const source = model();
    render(<ColumnSemanticsPanel model={source} />);
    fireEvent.change(screen.getByRole("combobox"), {
      target: { value: "currency" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Review columns" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe("currency");
    expect(source.reload).not.toHaveBeenCalled();
  });
});
