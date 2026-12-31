// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { DashboardSummaryJson } from "@/lib/dashboards/client";
import type { DashboardTag } from "@/lib/dashboards/tags";
import { DashboardTagsDialog } from "./dashboard-tags-dialog";

const open: DashboardTag = { id: "t1", name: "Sales", restricted: false };
const limited: DashboardTag = { id: "t2", name: "Finance", restricted: true };
const calls: [string, string][] = [];
const onChange = vi.fn();

beforeEach(() => {
  calls.length = 0;
  onChange.mockReset();
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    calls.push([init?.method ?? "GET", url]);
    if (url === "/api/dashboard-tags")
      return Response.json(
        init?.method === "POST"
          ? { tag: { id: "t3", name: "New", restricted: false } }
          : { tags: [limited, open] },
      );
    return Response.json({ dashboard: { tags: [open] } });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = (tags: DashboardTag[], canManage = false) =>
  render(
    <DashboardTagsDialog
      dashboard={{ id: "d1", title: "Revenue", tags } as unknown as DashboardSummaryJson}
      canManage={canManage}
      onChange={onChange}
      onClose={() => {}}
    />,
  );
const box = (name: RegExp) => screen.findByRole("checkbox", { name });

it("adds and removes an open tag at once", async () => {
  show([]);
  await userEvent.click(await box(/Sales/));
  await waitFor(() => expect(onChange).toHaveBeenCalledWith([open]));
  expect(calls.at(-1)).toEqual(["POST", "/api/dashboards/d1/tags"]);
});

it("says what a limited tag does, and that its author can't undo it, before adding it", async () => {
  show([]);
  await userEvent.click(await box(/Finance/));
  expect(screen.getByText(/With several limited tags, a person needs access to each/)).toBeTruthy();
  expect(screen.getByText(/Only an Owner or Admin can take the tag off again/)).toBeTruthy();
  expect(calls).toHaveLength(1);
  await userEvent.click(screen.getByRole("button", { name: "Add tag" }));
  await waitFor(() => expect(onChange).toHaveBeenCalled());
});

it("locks a limited tag on the author's dashboard, and lets an Admin take it off after asking", async () => {
  show([limited]);
  expect(((await box(/Finance/)) as HTMLInputElement).disabled).toBe(true);
  cleanup();
  show([limited], true);
  await userEvent.click(await box(/Finance/));
  expect(screen.getByText(/more people may see it/)).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Remove tag" }));
  await waitFor(() => expect(calls.at(-1)).toEqual(["DELETE", "/api/dashboards/d1/tags/t2"]));
});

it("makes a new tag and puts it on", async () => {
  show([]);
  await box(/Sales/);
  await userEvent.type(screen.getByRole("textbox", { name: "New tag" }), "New");
  await userEvent.click(screen.getByRole("button", { name: "Add" }));
  await waitFor(() => expect(onChange).toHaveBeenCalled());
  expect(calls.slice(-2)).toEqual([
    ["POST", "/api/dashboard-tags"],
    ["POST", "/api/dashboards/d1/tags"],
  ]);
});
