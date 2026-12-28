// @vitest-environment jsdom
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { DatasetCustomerScope } from "@/lib/customer-access/contract-customer-scope";
import { CustomerColumnSetting } from "./customer-column-setting";

beforeAll(() => {
  HTMLElement.prototype.hasPointerCapture = () => false;
  HTMLElement.prototype.setPointerCapture = () => {};
  HTMLElement.prototype.releasePointerCapture = () => {};
  HTMLElement.prototype.scrollIntoView = () => {};
});
afterEach(cleanup);

const unscoped: DatasetCustomerScope = {
  dataset: "orders",
  scoped: false,
  scopedBy: null,
  candidate: "tenant_id",
  via: null,
  shared: false,
};
const setup = (over: Partial<Parameters<typeof CustomerColumnSetting>[0]> = {}) => {
  const onChange = vi.fn(async () => true);
  render(
    <CustomerColumnSetting
      scope={unscoped}
      columns={["tenant_id", "order_id"]}
      disabled={false}
      error={null}
      onChange={onChange}
      {...over}
    />,
  );
  return { onChange, user: userEvent.setup() };
};

it("suggests the column that looks like the customer, and saves it", async () => {
  const { onChange, user } = setup();
  await user.click(screen.getByRole("button", { name: "Shared with every customer" }));
  expect(screen.getByRole("dialog").textContent).toContain("reads only the rows where tenant_id");
  expect(onChange).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(onChange).toHaveBeenCalledWith("tenant_id");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("shows the column in use, and can share the dataset again", async () => {
  const { onChange, user } = setup({
    scope: { ...unscoped, scoped: true, scopedBy: "tenant_id", candidate: null },
  });
  await user.click(screen.getByRole("button", { name: "Per customer: tenant_id" }));
  // Nothing has changed yet.
  expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
  await user.click(screen.getByRole("combobox", { name: "Customer column" }));
  await user.click(await screen.findByRole("option", { name: /None/ }));
  expect(screen.getByRole("dialog").textContent).toContain("Any API key can read every row.");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(onChange).toHaveBeenCalledWith(null);
});

it("stays open and says why when it wasn't saved", async () => {
  const { user } = setup({ onChange: async () => false, error: "The draft changed." });
  await user.click(screen.getByRole("button", { name: "Shared with every customer" }));
  expect(screen.queryByText("The draft changed.")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("The draft changed.")).toBeTruthy();
});

it("says a dataset that belongs to another needs a column of its own", async () => {
  const { user } = setup({
    scope: {
      ...unscoped,
      candidate: "project_id",
      via: { dataset: "projects", customerColumn: "tenant_id" },
    },
    columns: ["project_id"],
  });
  await user.click(screen.getByRole("button", { name: "Shared with every customer" }));
  expect(screen.getByRole("dialog").textContent).toContain("Its rows belong to projects");
});
