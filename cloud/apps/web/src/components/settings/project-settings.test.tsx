// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ProjectSettings, type ProjectRow } from "./project-settings";

const navigation = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => navigation }));

beforeAll(() => {
  HTMLElement.prototype.hasPointerCapture = () => false;
  HTMLElement.prototype.setPointerCapture = () => {};
  HTMLElement.prototype.releasePointerCapture = () => {};
  HTMLElement.prototype.scrollIntoView = () => {};
});
beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

const projects: ProjectRow[] = [
  { id: "p1", name: "Analytics", slug: "analytics", connected: true, live: true, current: true },
];

it("renames the current project while keeping its slug", async () => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(
    Response.json({ name: "Revenue", slug: "analytics", live: true }),
  );
  const user = userEvent.setup();
  render(<ProjectSettings projects={projects} canCreate />);

  await user.click(screen.getByRole("button", { name: "Options for Analytics" }));
  await user.click(await screen.findByRole("menuitem", { name: "Rename Analytics" }));
  const dialog = await screen.findByRole("dialog");
  await user.clear(within(dialog).getByLabelText("Project name"));
  await user.type(within(dialog).getByLabelText("Project name"), "Revenue");
  await user.click(within(dialog).getByRole("button", { name: "Rename" }));

  expect(fetch).toHaveBeenCalledWith(
    "/v1/projects/analytics",
    expect.objectContaining({ method: "PATCH", body: JSON.stringify({ name: "Revenue" }) }),
  );
  expect(await screen.findByText("Revenue")).toBeTruthy();
  expect(screen.getByText("analytics")).toBeTruthy();
  expect(navigation.refresh).toHaveBeenCalled();
});

it("clears a rename failure when the dialog is cancelled", async () => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(
    Response.json({ error: { message: "That name is unavailable." } }, { status: 409 }),
  );
  const user = userEvent.setup();
  render(<ProjectSettings projects={projects} canCreate />);

  await user.click(screen.getByRole("button", { name: "Options for Analytics" }));
  await user.click(await screen.findByRole("menuitem", { name: "Rename Analytics" }));
  const dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: "Rename" }));
  expect(await within(dialog).findByText("That name is unavailable.")).toBeTruthy();
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

  expect(screen.queryByText("That name is unavailable.")).toBeNull();
});

it("does not offer rename to a read-only workspace member", () => {
  render(<ProjectSettings projects={projects} canCreate={false} />);
  expect(screen.queryByRole("button", { name: "Options for Analytics" })).toBeNull();
});
