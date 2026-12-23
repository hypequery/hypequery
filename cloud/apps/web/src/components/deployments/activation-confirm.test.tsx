// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DeploymentActivationConfirm } from "./activation-confirm";

const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("./dashboard-breakage-report", () => ({ ReleaseDashboardBreakage: () => null }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const setup = (response: Response) => {
  const fetch = vi.fn().mockResolvedValue(response);
  vi.stubGlobal("fetch", fetch);
  const onDone = vi.fn();
  render(
    <DeploymentActivationConfirm
      release={{ label: "Release 3", releaseIdentity: "r3", wasActive: false }}
      expectedRevision="rev-2"
      onDone={onDone}
      onCancel={vi.fn()}
    />,
  );
  return { fetch, onDone };
};
const makeLive = () => userEvent.click(screen.getByRole("button", { name: "Make live" }));

it("makes the release live against the revision that was shown", async () => {
  const { fetch, onDone } = setup(Response.json({ ok: true }));
  await makeLive();
  await waitFor(() => expect(onDone).toHaveBeenCalledOnce());
  expect(JSON.parse(fetch.mock.calls[0]![1].body)).toEqual({
    releaseIdentity: "r3",
    expectedRevision: "rev-2",
  });
  expect(refresh).toHaveBeenCalledOnce();
});

it("shows what is live now when Production moved on", async () => {
  const { onDone } = setup(Response.json({ error: "Production changed." }, { status: 409 }));
  await makeLive();
  expect(await screen.findByText("Production changed.")).toBeTruthy();
  expect(refresh).toHaveBeenCalledOnce();
  expect(onDone).not.toHaveBeenCalled();
});

it("leaves the page alone after any other failure", async () => {
  setup(Response.json({ error: "Not now." }, { status: 500 }));
  await makeLive();
  expect(await screen.findByText("Not now.")).toBeTruthy();
  expect(refresh).not.toHaveBeenCalled();
});
