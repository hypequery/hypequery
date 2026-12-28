// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { prepareProtocolDeploymentContract } from "@hypequery/protocol";
import { DraftMeasureEditor } from "./draft-measure-editor";
import type { DraftWorkingCopy } from "../use-draft-working-copy";
import type { DraftState } from "@/lib/semantic-draft/draft-state";
import { validateMeasureEdits } from "@/lib/semantic-draft/edits/measure-edit";
import { dimensionEditOf } from "@/lib/semantic-draft/contract/dimension-input";
import { measureEditOf } from "@/lib/semantic-draft/contract/measure-input";
import { accessEditOf } from "@/lib/semantic-draft/contract/access-input";
import { readPendingEdits, retainPendingEdits } from "@/lib/semantic-draft/client/pending-edits";
import { datasetAllowedFilters } from "@/lib/contracts";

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
      filters: [
        {
          name: "status_filter",
          field: "status",
          operators: ["eq"],
          label: "Status filter",
          synonyms: ["stage"],
        },
      ],
      relationships: [],
    },
  ],
}).contract;
const initial: DraftState = {
  deploymentDraftId: "filter-integration",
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
const reload = vi.fn(async () => {}),
  dirty = vi.fn();
let stored = initial;
const put = vi.fn();
function Harness({
  id,
  revision,
  readOnly = false,
  withDependency = false,
  over = {},
}: {
  id: string;
  revision?: number;
  readOnly?: boolean;
  withDependency?: boolean;
  over?: Partial<DraftState>;
}) {
  const [state, setState] = useState({
    ...initial,
    deploymentDraftId: id,
    draft: withDependency
      ? prepareProtocolDeploymentContract({
          ...contract,
          datasets: contract.datasets.map((dataset) => ({
            ...dataset,
            measures: [
              {
                ...dataset.measures[0]!,
                filters: [
                  {
                    kind: "comparison",
                    operator: "eq",
                    left: { kind: "reference", name: "status_filter" },
                    right: { kind: "literal", value: "paid" },
                  },
                ],
              },
            ],
          })),
        }).contract
      : contract,
    ...over,
  });
  const model = {
    state: revision ? { ...state, revision } : state,
    setState,
    readOnly,
    busy: false,
    checking: false,
    reload,
    setBusy: () => {},
  } as unknown as DraftWorkingCopy;
  return <DraftMeasureEditor model={model} onDirtyChange={dirty} />;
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
        input.filters,
      );
      return Response.json(result, { status: result.ok ? 200 : 422 });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const filters = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole("button", { name: /^Custom filters/ }));
  await screen.findByRole("table", { name: "Editable filters" });
};
const waitApply = async () =>
  waitFor(() =>
    expect((screen.getByRole("button", { name: "Apply" }) as HTMLButtonElement).disabled).toBe(
      false,
    ),
  );
describe("filter editing in the shared draft session", () => {
  it("validates, applies and autosaves operator and metadata edits with the original revision", async () => {
    const user = userEvent.setup();
    render(<Harness id="filter-save" />);
    await filters(user);
    await user.click(await rowAction(user, "Edit filter status_filter"));
    await user.clear(screen.getByRole("textbox", { name: "Filter label" }));
    await user.type(screen.getByRole("textbox", { name: "Filter label" }), "Order status");
    await user.click(screen.getByRole("checkbox", { name: "In list (in)" }));
    await waitApply();
    expect(put).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(put).toHaveBeenCalledOnce(), { timeout: 3000 });
    expect(put.mock.calls[0]![0].expectedRevision).toBe(1);
    expect(datasetAllowedFilters(stored.draft.datasets[0]!)[0]!.label).toBe("Order status");
    expect(datasetAllowedFilters(stored.draft.datasets[0]!)[0]!.operators).toEqual(["eq", "in"]);
    expect(datasetAllowedFilters(stored.draft.datasets[0]!)[0]!.synonyms).toEqual(["stage"]);
    expect(stored.draft.datasets[0]!.dimensions).toEqual(contract.datasets[0]!.dimensions);
    expect(stored.draft.datasets[0]!.measures).toEqual(contract.datasets[0]!.measures);
  }, 15000);
  it("keeps unapplied filter text through client navigation without saving it", async () => {
    const user = userEvent.setup(),
      view = render(<Harness id="filter-recover" />);
    await filters(user);
    await user.click(await rowAction(user, "Edit filter status_filter"));
    await user.type(screen.getByRole("textbox", { name: "Filter label" }), " local");
    view.unmount();
    render(<Harness id="filter-recover" />);
    await filters(user);
    expect((screen.getByRole("textbox", { name: "Filter label" }) as HTMLInputElement).value).toBe(
      "Status filter local",
    );
    expect(put).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(readPendingEdits("filter-recover")).toBeUndefined();
  }, 15000);
  it("recovers a dimension-only retained session without dropping named filters", async () => {
    const edits = contract.datasets[0]!.measures.map(measureEditOf),
      dimensions = contract.datasets[0]!.dimensions.map(dimensionEditOf),
      access = accessEditOf(contract.datasets[0]!);
    retainPendingEdits("old-dimension-session", {
      datasetName: "orders",
      baseline: { revision: 1, edits, dimensions, access },
      edits,
      dimensions: [{ ...dimensions[0]!, label: "Recovered status" }],
      access,
      editor: null,
      dimensionEditor: null,
    });
    render(<Harness id="old-dimension-session" />);
    await waitFor(() => expect(put).toHaveBeenCalledOnce(), { timeout: 3000 });
    expect(datasetAllowedFilters(stored.draft.datasets[0]!)).toEqual(
      datasetAllowedFilters(contract.datasets[0]!),
    );
  }, 15000);
  it("retains filter inputs and blocks Apply after a newer revision", async () => {
    const user = userEvent.setup(),
      view = render(<Harness id="filter-stale" />);
    await filters(user);
    await user.click(await rowAction(user, "Edit filter status_filter"));
    await user.type(screen.getByRole("textbox", { name: "Filter label" }), " local");
    view.rerender(<Harness id="filter-stale" revision={2} />);
    expect((screen.getByRole("textbox", { name: "Filter label" }) as HTMLInputElement).value).toBe(
      "Status filter local",
    );
    expect((screen.getByRole("button", { name: "Apply" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(put).not.toHaveBeenCalled();
  }, 15000);
  it("confirms unused filter deletion then autosaves it", async () => {
    const user = userEvent.setup();
    render(<Harness id="filter-delete" />);
    await filters(user);
    await rowAction(user, "Delete filter status_filter");
    await waitFor(() =>
      expect(
        (screen.getByRole("menuitem", { name: "Delete filter status_filter" }) as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    );
    await user.click(screen.getByRole("menuitem", { name: "Delete filter status_filter" }));
    expect(put).not.toHaveBeenCalled();
    await user.click(await screen.findByRole("button", { name: "Delete filter" }));
    await waitFor(() => expect(put).toHaveBeenCalledOnce(), { timeout: 3000 });
    expect(datasetAllowedFilters(stored.draft.datasets[0]!)).toEqual([]);
  }, 15000);
  it("refuses deleting a filter used by a measure while preserving the row", async () => {
    const user = userEvent.setup();
    render(<Harness id="filter-dependent" withDependency />);
    await filters(user);
    await rowAction(user, "Delete filter status_filter");
    await waitFor(() =>
      expect(
        (screen.getByRole("menuitem", { name: "Delete filter status_filter" }) as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    );
    await user.click(screen.getByRole("menuitem", { name: "Delete filter status_filter" }));
    await user.click(await screen.findByRole("button", { name: "Delete filter" }));
    expect(screen.getByText(/Cannot delete status_filter: used by measure count/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Options for filter status_filter" })).toBeTruthy();
    expect(put).not.toHaveBeenCalled();
  }, 15000);
  it("keeps read-only models and unfinished dimension rows from opening filter editors", async () => {
    const user = userEvent.setup(),
      view = render(<Harness id="filter-readonly" readOnly />);
    await filters(user);
    expect((screen.getByRole("button", { name: "Add filter" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    view.unmount();
    render(<Harness id="one-editor" />);
    await user.click(screen.getByRole("button", { name: /^Dimensions/ }));
    await user.click(await rowAction(user, "Edit dimension status"));
    await filters(user);
    expect(
      ((await rowAction(user, "Edit filter status_filter")) as HTMLButtonElement).disabled,
    ).toBe(true);
  }, 15000);
});

describe("the dataset's customer column", () => {
  const draft = prepareProtocolDeploymentContract({
    ...contract,
    datasets: contract.datasets.map((dataset) => ({
      ...dataset,
      dimensions: [
        ...dataset.dimensions,
        {
          name: "tenant",
          type: "string",
          source: { kind: "column", column: "tenant_id" },
          filterable: true,
          groupable: true,
        },
      ],
    })),
  }).contract;
  const button = () => screen.getByRole("button", { name: "Shared with every customer" });

  it("warns until a member has confirmed the dataset is shared on purpose", () => {
    const view = render(<Harness id="unsettled" over={{ draft }} />);
    expect(button().className).toContain("text-draft");
    view.unmount();
    render(
      <Harness
        id="settled"
        over={{ draft, sharedDatasets: { orders: { column: "tenant_id" } } }}
      />,
    );
    expect(button().className).not.toContain("text-draft");
  });
});
