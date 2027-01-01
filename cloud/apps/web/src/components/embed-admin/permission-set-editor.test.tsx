// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CatalogDataset } from "@/lib/embed-admin/field-catalog";
import type { StoredPermissionSet } from "@/lib/embed-admin/permission-set-form";
import { nameFromLabel, PermissionSetEditor } from "./permission-set-editor";

const CATALOG: CatalogDataset[] = [
  {
    name: "shipments",
    tenantScoped: true,
    dimensions: [
      { name: "region", label: "Region", sensitive: false },
      { name: "carrier", label: "Carrier", sensitive: false },
    ],
    measures: [{ name: "revenue", label: "Revenue", sensitive: true }],
  },
  { name: "fx_rates", tenantScoped: false, dimensions: [], measures: [] },
];

const stored: StoredPermissionSet = {
  id: "ps-1",
  name: "shipper",
  label: "Shipper",
  datasets: { shipments: { dimensions: "*", measures: "*" } },
  starterPrompts: [],
  allowExport: false,
  showQuery: true,
  modelTier: "standard",
  limits: { messagesPerUserPerDay: 50, messagesPerTenantPerDay: 1000 },
  revision: 4,
};

function respond(status: number, body: unknown) {
  return vi.fn(async () => new Response(JSON.stringify(body), { status }));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("permission set editor", () => {
  it("derives the token name from the label", () => {
    expect(nameFromLabel("Shipping analysts (EU)")).toBe("shipping-analysts-eu");
    expect(nameFromLabel("2024 report")).toBe("report");
  });

  it("creates a set with the chosen fields only", async () => {
    const fetch = respond(201, { permissionSet: { ...stored, id: "ps-2" } });
    vi.stubGlobal("fetch", fetch);
    const onSaved = vi.fn();
    const user = userEvent.setup();
    render(
      <PermissionSetEditor
        stored={null}
        catalog={CATALOG}
        canManage
        onSaved={onSaved}
        onCancel={vi.fn()}
      />,
    );
    await user.type(screen.getByLabelText("Name"), "Shipping analysts");
    expect(screen.getByLabelText("Token name")).toHaveProperty("value", "shipping-analysts");
    await user.click(screen.getByLabelText("End users can see shipments"));
    await user.click(screen.getByLabelText(/All dimensions, including ones added later/));
    await user.click(screen.getByLabelText(/Carrier/));
    expect(screen.getByText("2 of 3 fields · 1 hidden")).toBeTruthy();
    expect(screen.getByText("Same rows for every customer")).toBeTruthy();
    // Beside the field in the list, and in the note under "All".
    expect(screen.getAllByText("Sensitive")).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: "Create permission set" }));

    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/embed/permission-sets");
    expect(JSON.parse(String(init.body))).toMatchObject({
      name: "shipping-analysts",
      label: "Shipping analysts",
      datasets: { shipments: { dimensions: ["region"], measures: "*" } },
    });
  });

  it("keeps the datasets listed, ticked and locked, under Every dataset", async () => {
    const user = userEvent.setup();
    render(
      <PermissionSetEditor
        stored={null}
        catalog={CATALOG}
        canManage
        onSaved={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    const shipments = () => screen.getByLabelText<HTMLInputElement>("End users can see shipments");
    await user.click(screen.getByLabelText(/Every dataset/));
    expect(shipments().checked).toBe(true);
    expect(shipments().disabled).toBe(true);
    // Unticking brings back what was chosen before.
    await user.click(screen.getByLabelText(/Every dataset/));
    expect(shipments().checked).toBe(false);
    expect(shipments().disabled).toBe(false);
  });

  it("refuses a set that shows nothing, without calling the API", async () => {
    const fetch = respond(201, {});
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    render(
      <PermissionSetEditor
        stored={null}
        catalog={CATALOG}
        canManage
        onSaved={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    await user.type(screen.getByLabelText("Name"), "Empty");
    await user.click(screen.getByRole("button", { name: "Create permission set" }));
    expect(await screen.findByText("Choose at least one dataset end users can see.")).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("saves against the revision it was opened at, and explains a conflict", async () => {
    const fetch = respond(409, {
      error: "Someone else changed this permission set. Reload it and apply your edit again.",
    });
    vi.stubGlobal("fetch", fetch);
    const onCancel = vi.fn();
    const user = userEvent.setup();
    render(
      <PermissionSetEditor
        stored={stored}
        catalog={CATALOG}
        canManage
        onSaved={vi.fn()}
        onCancel={onCancel}
      />,
    );
    expect(screen.getByLabelText("Token name")).toHaveProperty("disabled", true);
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText(/Someone else changed this permission set/)).toBeTruthy();
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/embed/permission-sets/ps-1");
    expect(JSON.parse(String(init.body)).expectedRevision).toBe(4);
    await user.click(screen.getByRole("button", { name: "Back to the list" }));
    expect(onCancel).toHaveBeenCalled();
  });

  it("is read-only without embed:manage", () => {
    render(
      <PermissionSetEditor
        stored={stored}
        catalog={CATALOG}
        canManage={false}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
    expect(screen.getByLabelText("End users can see shipments")).toHaveProperty("disabled", true);
  });
});
