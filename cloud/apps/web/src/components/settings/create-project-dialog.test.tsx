// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { projectsApi } from "@/lib/projects/client";
import { CreateProjectDialog } from "./create-project-dialog";

const assign = vi.fn();
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  assign.mockReset();
});

async function openDialog(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "New project" }));
  return within(await screen.findByRole("dialog"));
}

it("names a project in a dialog, creates it, and opens its data model", async () => {
  vi.stubGlobal("location", { ...window.location, assign });
  const create = vi.spyOn(projectsApi, "create").mockResolvedValue({} as never);
  const user = userEvent.setup();
  render(<CreateProjectDialog />);
  expect(screen.queryByLabelText("Project name")).toBeNull();
  const dialog = await openDialog(user);
  const submit = dialog.getByRole<HTMLButtonElement>("button", { name: "Create project" });
  expect(submit.disabled).toBe(true);
  await user.type(dialog.getByLabelText("Project name"), " Sales Reports ");
  expect(dialog.getByText("sales-reports")).toBeTruthy();
  await user.click(submit);
  await waitFor(() => expect(assign).toHaveBeenCalledWith("/datasets"));
  expect(create).toHaveBeenCalledWith("Sales Reports");
});

it("shows why it couldn't be created, and starts clean when reopened", async () => {
  vi.stubGlobal("location", { ...window.location, assign });
  vi.spyOn(projectsApi, "create").mockRejectedValue(new Error("That name is taken."));
  const user = userEvent.setup();
  render(<CreateProjectDialog />);
  let dialog = await openDialog(user);
  await user.type(dialog.getByLabelText("Project name"), "Analytics{Enter}");
  expect(await dialog.findByText("That name is taken.")).toBeTruthy();
  expect(assign).not.toHaveBeenCalled();
  await user.click(dialog.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  dialog = await openDialog(user);
  expect(dialog.queryByText("That name is taken.")).toBeNull();
  expect(dialog.getByLabelText<HTMLInputElement>("Project name").value).toBe("");
});
