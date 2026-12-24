// @vitest-environment jsdom
import { useEffect, useState } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { prepareProtocolDeploymentContract } from "@hypequery/protocol";
import { DraftMeasureEditor } from "./draft-measure-editor";
import type { DraftWorkingCopy } from "../use-draft-working-copy";
import type { DraftState } from "@/lib/semantic-draft/draft-state";
import { validateMeasureEdits } from "@/lib/semantic-draft/edits/measure-edit";
import { measureEditOf } from "@/lib/semantic-draft/contract/measure-input";
import { accessEditOf } from "@/lib/semantic-draft/contract/access-input";
import { readPendingEdits, retainPendingEdits } from "@/lib/semantic-draft/client/pending-edits";

/** Opens a row's options menu (row actions live there) and returns the named item. */
async function rowAction(user: { click: (element: Element) => Promise<void> }, name: string) {
  const target = name.replace(/^(Edit|Delete) /, "");
  await user.click(screen.getByRole("button", { name: `Options for ${target}` }));
  return screen.findByRole("menuitem", { name });
}

const contract = prepareProtocolDeploymentContract({
  kind: "hypequery-deployment",
  version: 2,
  datasets: [
    {
      name: "orders",
      source: "orders",
      tenant: { kind: "not-required" },
      endpoint: {
        access: { kind: "authenticated", roles: [], scopes: [] },
        tenant: { kind: "not-required" },
      },
      dimensions: [
        {
          name: "status",
          type: "string",
          source: { kind: "column", column: "state" },
          filterable: true,
          groupable: true,
          label: "Status",
          synonyms: ["stage"],
        },
      ],
      measures: [
        { name: "count", aggregation: "count", field: "id", filters: [], label: "Orders" },
      ],
      filters: [],
      relationships: [],
    },
  ],
}).contract;
const initial: DraftState = {
  deploymentDraftId: "dimension-integration",
  name: "Sales draft",
  revision: 1,
  draft: contract,
  savedContract: contract,
  everSaved: false,
  schema: {
    database: "analytics",
    truncated: false,
    tables: [
      {
        name: "orders",
        supported: true,
        comment: "",
        columns: [
          { name: "id", type: "UInt64", supported: true, comment: "" },
          { name: "state", type: "String", supported: true, comment: "" },
        ],
      },
    ],
  },
  businessProfile: {},
  resetPhrase: "reset",
  managedBy: "chat",
  archived: false,
  canReset: false,
  gates: [],
  draftIdentity: null,
};
const suggestionSchema: DraftState["schema"] = {
  ...initial.schema,
  tables: initial.schema.tables.map((table) => ({
    ...table,
    columns: [
      ...table.columns,
      { name: "amount", type: "Float64", supported: true, comment: "" },
      { name: "country", type: "LowCardinality(String)", supported: true, comment: "" },
    ],
  })),
};
const reload = vi.fn(async () => {}),
  dirty = vi.fn();
let stored = initial;
const put = vi.fn();
/** The harness model's setState, for changes made elsewhere (documents, the assistant). */
let harnessSetState: (update: (current: DraftState) => DraftState) => void = () => {};
function Harness({
  id,
  revision,
  readOnly = false,
  withDefault = false,
  withSuggestions = false,
  editorShown = true,
}: {
  id: string;
  revision?: number;
  readOnly?: boolean;
  withDefault?: boolean;
  withSuggestions?: boolean;
  /** False unmounts the editor (e.g. the Chat | Model toggle), keeping the model. */
  editorShown?: boolean;
}) {
  const [state, setState] = useState({
    ...initial,
    deploymentDraftId: id,
    schema: withSuggestions ? suggestionSchema : initial.schema,
    draft: withDefault
      ? prepareProtocolDeploymentContract({
          ...contract,
          datasets: contract.datasets.map((dataset) => ({
            ...dataset,
            defaults: { dimensions: ["status"] },
          })),
        }).contract
      : contract,
  });
  const [busy, setBusy] = useState(false);
  const model = {
    state: revision ? { ...state, revision } : state,
    setState,
    readOnly,
    busy,
    checking: false,
    reload,
    setBusy,
  } as unknown as DraftWorkingCopy;
  useEffect(() => {
    harnessSetState = setState as typeof harnessSetState;
  }, []);
  return editorShown ? <DraftMeasureEditor model={model} onDirtyChange={dirty} /> : null;
}
beforeAll(() => {
  HTMLElement.prototype.hasPointerCapture = () => false;
  HTMLElement.prototype.setPointerCapture = () => {};
  HTMLElement.prototype.releasePointerCapture = () => {};
  HTMLElement.prototype.scrollIntoView = () => {};
});
beforeEach(() => {
  vi.clearAllMocks();
  stored = structuredClone(initial);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, options?: RequestInit) => {
      const input = JSON.parse(String(options?.body));
      if (options?.method === "PUT") {
        put(input);
        if (input.expectedRevision !== stored.revision)
          return Response.json({ error: "Draft changed." }, { status: 409 });
        stored = { ...stored, draft: input.contract, revision: stored.revision + 1 };
        return Response.json({
          draft: {
            contract: stored.draft,
            revision: stored.revision,
            draftIdentity: "saved",
            gates: [],
          },
        });
      }
      const result = validateMeasureEdits(
        stored.draft,
        stored.schema,
        input.dataset,
        input.measures,
        input.access,
        input.dimensions,
      );
      return Response.json(result, { status: result.ok ? 200 : 422 });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const dimensions = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole("button", { name: /^Dimensions/ }));
  await screen.findByRole("table", { name: "Editable dimensions" });
};
const waitApply = async () =>
  waitFor(() =>
    expect((screen.getByRole("button", { name: "Apply" }) as HTMLButtonElement).disabled).toBe(
      false,
    ),
  );
describe("dimension editing in the shared draft session", () => {
  it("validates the complete candidate, applies and autosaves dimensions with the original revision", async () => {
    const user = userEvent.setup();
    render(<Harness id="dim-save" />);
    await dimensions(user);
    await user.click(await rowAction(user, "Edit dimension status"));
    await user.clear(screen.getByRole("textbox", { name: "Dimension label" }));
    await user.type(screen.getByRole("textbox", { name: "Dimension label" }), "Order status");
    await waitApply();
    expect(put).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(put).toHaveBeenCalledOnce(), { timeout: 2500 });
    expect(put.mock.calls[0]![0].expectedRevision).toBe(1);
    expect(stored.draft.datasets[0]!.dimensions[0]!.label).toBe("Order status");
    expect(stored.draft.datasets[0]!.dimensions[0]!.synonyms).toEqual(["stage"]);
    expect(stored.draft.datasets[0]!.measures).toEqual(contract.datasets[0]!.measures);
    expect(stored.draft.datasets[0]!.endpoint).toEqual(contract.datasets[0]!.endpoint);
  }, 15000);
  it("autosaves every later edit after a save completes", async () => {
    const user = userEvent.setup();
    render(<Harness id="dim-resave" />);
    await dimensions(user);
    for (const [round, label] of ["First", "Second", "Third"].entries()) {
      await user.click(await rowAction(user, "Edit dimension status"));
      await user.clear(screen.getByRole("textbox", { name: "Dimension label" }));
      await user.type(screen.getByRole("textbox", { name: "Dimension label" }), label);
      await waitApply();
      await user.click(screen.getByRole("button", { name: "Apply" }));
      await waitFor(() => expect(put).toHaveBeenCalledTimes(round + 1), { timeout: 2500 });
      await waitFor(() => expect(stored.draft.datasets[0]!.dimensions[0]!.label).toBe(label));
      expect(put.mock.calls[round]![0].expectedRevision).toBe(round + 1);
    }
  }, 20000);
  it("never replays a finished save when the editor mounts again", async () => {
    const user = userEvent.setup();
    const view = render(<Harness id="dim-remount" />);
    await dimensions(user);
    await user.click(await rowAction(user, "Edit dimension status"));
    await user.clear(screen.getByRole("textbox", { name: "Dimension label" }));
    await user.type(screen.getByRole("textbox", { name: "Dimension label" }), "First");
    await waitApply();
    await user.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(put).toHaveBeenCalledOnce(), { timeout: 2500 });
    await screen.findByRole("button", { name: "Options for dimension status" });
    // Elsewhere (a document save, the assistant) moves the draft on, then the editor
    // unmounts and comes back (the Chat | Model toggle).
    stored = { ...stored, revision: stored.revision + 1, businessProfile: { summary: "Docs" } };
    act(() => harnessSetState(() => ({ ...stored, deploymentDraftId: "dim-remount" })));
    view.rerender(<Harness id="dim-remount" editorShown={false} />);
    view.rerender(<Harness id="dim-remount" />);
    await dimensions(user);
    await user.click(await rowAction(user, "Edit dimension status"));
    await user.clear(screen.getByRole("textbox", { name: "Dimension label" }));
    await user.type(screen.getByRole("textbox", { name: "Dimension label" }), "Second");
    await waitApply();
    await user.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(2), { timeout: 2500 });
    expect(put.mock.calls[1]![0].expectedRevision).toBe(3);
    await waitFor(() => expect(stored.draft.datasets[0]!.dimensions[0]!.label).toBe("Second"));
  }, 20000);
  it("keeps unfinished row text across navigation without autosaving it", async () => {
    const user = userEvent.setup();
    const view = render(<Harness id="dim-recover" />);
    await dimensions(user);
    await user.click(await rowAction(user, "Edit dimension status"));
    await user.clear(screen.getByRole("textbox", { name: "Dimension label" }));
    await user.type(screen.getByRole("textbox", { name: "Dimension label" }), "Unfinished status");
    view.unmount();
    render(<Harness id="dim-recover" />);
    await dimensions(user);
    expect(
      (screen.getByRole("textbox", { name: "Dimension label" }) as HTMLInputElement).value,
    ).toBe("Unfinished status");
    expect(readPendingEdits("dim-recover")).toBeTruthy();
    expect(put).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(readPendingEdits("dim-recover")).toBeUndefined();
  }, 15000);
  it("preserves dimensions when recovering an older measure-only session", async () => {
    const edits = contract.datasets[0]!.measures.map(measureEditOf),
      access = accessEditOf(contract.datasets[0]!);
    retainPendingEdits("legacy-session", {
      datasetName: "orders",
      baseline: { revision: 1, edits, access },
      edits: [{ ...edits[0]!, label: "Recovered orders" }],
      access,
      editor: null,
    });
    render(<Harness id="legacy-session" />);
    await waitFor(() => expect(put).toHaveBeenCalledOnce(), { timeout: 3000 });
    expect(stored.draft.datasets[0]!.dimensions).toEqual(contract.datasets[0]!.dimensions);
    expect(stored.draft.datasets[0]!.measures[0]!.label).toBe("Recovered orders");
  }, 15000);
  it("retains row text after a newer revision and leaves Cancel available", async () => {
    const user = userEvent.setup();
    const view = render(<Harness id="dim-stale" />);
    await dimensions(user);
    await user.click(await rowAction(user, "Edit dimension status"));
    await user.type(screen.getByRole("textbox", { name: "Dimension label" }), " local");
    view.rerender(<Harness id="dim-stale" revision={2} />);
    expect(
      (screen.getByRole("textbox", { name: "Dimension label" }) as HTMLInputElement).value,
    ).toBe("Status local");
    expect((screen.getByRole("button", { name: "Apply" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(
      screen.getByText(/The assistant changed this draft while you had unsaved edits/),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(put).not.toHaveBeenCalled();
  }, 15000);
  it("follows the draft when it changes and nothing here is unsaved", async () => {
    const user = userEvent.setup();
    const view = render(<Harness id="dim-follow" />);
    await dimensions(user);
    view.rerender(<Harness id="dim-follow" revision={2} />);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Reload table" })).toBeNull());
    expect(screen.queryByText(/The assistant changed this draft/)).toBeNull();
    // Still editable at the new revision: nothing to reload before saving.
    await user.click(await rowAction(user, "Edit dimension status"));
    expect(screen.getByRole("textbox", { name: "Dimension label" })).toBeTruthy();
  }, 15000);
  it("refuses a dependent deletion without removing its row", async () => {
    const user = userEvent.setup();
    render(<Harness id="dim-dependent" withDefault />);
    await dimensions(user);
    await rowAction(user, "Delete dimension status");
    await waitFor(() =>
      expect(
        (screen.getByRole("menuitem", { name: "Delete dimension status" }) as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    );
    await user.click(screen.getByRole("menuitem", { name: "Delete dimension status" }));
    await user.click(await screen.findByRole("button", { name: "Delete dimension" }));
    expect(screen.getByText(/Cannot delete status: used by default dimensions/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Options for dimension status" })).toBeTruthy();
    expect(put).not.toHaveBeenCalled();
  }, 15000);
  it("accepts a suggested sum into the shared validated autosave candidate", async () => {
    stored.schema = suggestionSchema;
    const user = userEvent.setup();
    render(<Harness id="suggestion-measure" withSuggestions />);
    // Suggestions sit in the dataset's ⋯ menu and open in a modal.
    await user.click(screen.getByRole("button", { name: "Dataset actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Suggested measures (1)" }));
    const accept = screen.getByRole("button", { name: "Add suggested measure sum_amount" });
    await waitFor(() => expect((accept as HTMLButtonElement).disabled).toBe(false));
    expect(put).not.toHaveBeenCalled();
    await user.click(accept);
    await waitFor(() => expect(put).toHaveBeenCalledOnce(), { timeout: 3000 });
    expect(
      stored.draft.datasets[0]!.measures.some(
        (measure) =>
          measure.name === "sum_amount" &&
          !("kind" in measure) &&
          measure.aggregation === "sum" &&
          measure.field === "amount",
      ),
    ).toBe(true);
    expect(stored.draft.datasets[0]!.dimensions).toEqual(contract.datasets[0]!.dimensions);
    expect(screen.queryByRole("button", { name: "Add suggested measure sum_amount" })).toBeNull();
  }, 15000);
  it("accepts a suggested dimension without opening or saving an unfinished row", async () => {
    stored.schema = suggestionSchema;
    const user = userEvent.setup();
    render(<Harness id="suggestion-dimension" withSuggestions />);
    await dimensions(user);
    // Suggestions sit in the dataset's ⋯ menu and open in a modal.
    await user.click(screen.getByRole("button", { name: "Dataset actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Suggested dimensions (1)" }));
    const accept = screen.getByRole("button", { name: "Add suggested dimension country" });
    await waitFor(() => expect((accept as HTMLButtonElement).disabled).toBe(false));
    await user.click(accept);
    await waitFor(() => expect(put).toHaveBeenCalledOnce(), { timeout: 3000 });
    expect(
      stored.draft.datasets[0]!.dimensions.find((dimension) => dimension.name === "country"),
    ).toMatchObject({
      type: "string",
      source: { kind: "column", column: "country" },
      filterable: true,
      groupable: true,
    });
    expect(screen.queryByRole("textbox", { name: "Dimension name" })).toBeNull();
  }, 15000);
  it("does not offer writable dimension actions in read-only models", async () => {
    const user = userEvent.setup();
    render(<Harness id="dim-readonly" readOnly />);
    await dimensions(user);
    expect(
      (screen.getByRole("button", { name: "Add dimension" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(((await rowAction(user, "Edit dimension status")) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(put).not.toHaveBeenCalled();
  }, 15000);
});
