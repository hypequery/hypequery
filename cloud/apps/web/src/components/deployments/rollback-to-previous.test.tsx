// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
import { RollbackToPrevious } from "./rollback-to-previous";

const revision = (c: string) => c.repeat(64);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("confirms before rolling back and sends the revision seen at confirmation", async () => {
  const fetcher = vi.fn(async () => Response.json({ status: "activated" }, { status: 201 }));
  vi.stubGlobal("fetch", fetcher);
  const user = userEvent.setup();
  const { rerender } = render(
    <RollbackToPrevious version="v1" release="11111111" expectedRevision={revision("a")} />,
  );
  await user.click(screen.getByRole("button", { name: "Roll back to 11111111" }));
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  // Only the dashboard check has been asked for; nothing rolled back.
  expect(fetcher).not.toHaveBeenCalledWith(expect.stringContaining("/rollback"), expect.anything());
  await user.click(screen.getByRole("button", { name: "Roll back to 11111111" }));
  // A background refresh while confirming must not retarget the reviewed rollback.
  rerender(<RollbackToPrevious version="v2" release="22222222" expectedRevision={revision("b")} />);
  expect(
    screen.getByText(
      (_, node) => node?.tagName === "P" && node.textContent === "Roll back to 11111111?",
    ),
  ).toBeTruthy();
  // Named by its short hash only: no version number.
  expect(screen.queryByText(/\bv\d+\b/)).toBeNull();
  await user.click(screen.getByRole("button", { name: "Roll back" }));
  expect(fetcher).toHaveBeenCalledWith(
    "/api/deployments/versions/v1/rollback",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ expectedRevision: revision("a") }),
    }),
  );
  expect(refresh).toHaveBeenCalledOnce();
});

it("explains a refused rollback and refreshes when Production moved", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({ error: "Production changed. Refresh before rolling back." }, { status: 409 }),
    ),
  );
  const user = userEvent.setup();
  render(<RollbackToPrevious version="v1" release="11111111" expectedRevision={revision("a")} />);
  await user.click(screen.getByRole("button", { name: "Roll back to 11111111" }));
  await user.click(screen.getByRole("button", { name: "Roll back" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Production changed");
  expect(screen.getByRole("button", { name: "Roll back to 11111111" })).toBeTruthy();
  expect(refresh).toHaveBeenCalledOnce();
});

it("names the dashboards a rollback would break while it is confirmed", async () => {
  const fetcher = vi.fn(async (url: string) =>
    url.startsWith("/api/deployments/dashboard-impact")
      ? Response.json({
          breakage: {
            tileCount: 1,
            privateCount: 0,
            dashboards: [
              {
                id: "d1",
                title: "Revenue",
                mine: true,
                tiles: [{ tileId: "t1", title: "By plan", missing: ["plan"] }],
              },
            ],
          },
        })
      : Response.json({ status: "activated" }, { status: 201 }),
  );
  vi.stubGlobal("fetch", fetcher);
  const user = userEvent.setup();
  render(<RollbackToPrevious version="v1" release="11111111" expectedRevision={revision("a")} />);
  await user.click(screen.getByRole("button", { name: "Roll back to 11111111" }));
  expect(await screen.findByText("Dashboards this breaks")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Revenue" }).getAttribute("href")).toBe("/dashboards/d1");
  expect(fetcher).toHaveBeenCalledWith(
    "/api/deployments/dashboard-impact?version=v1",
    expect.anything(),
  );
});
