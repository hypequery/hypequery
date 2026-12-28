// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("@/components/onboarding/funnel-tracker", () => ({ trackOnboarding: vi.fn() }));
vi.mock("@/components/onboarding/deployment-automation", () => ({
  DeploymentAutomation: () => null,
}));

import DatasetsOnboardingPage from "./page";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const readiness = (patch: object) => ({
  stored: true,
  activeReleaseIdentity: "live",
  connectionConfigured: true,
  executorConfigured: true,
  operation: null,
  deployed: true,
  status: "published",
  queryVerified: false,
  ...patch,
});
const stub = (status: () => Response) =>
  vi.fn(async (url: string) =>
    url === "/api/onboarding/deployment-status"
      ? status()
      : Response.json({ target: { project: { protocolName: "acme:analytics" } } }),
  );
const continueButton = () =>
  screen
    .getAllByRole("button", { name: /Continue/ })
    .concat(screen.queryAllByRole("link", { name: /Continue/ }))[0]!;

it("keeps Continue disabled for a release that can't run, and stops polling", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const fetch = stub(() =>
    Response.json(readiness({ connectionConfigured: false, status: "needs-connection" })),
  );
  vi.stubGlobal("fetch", fetch);
  render(<DatasetsOnboardingPage />);
  await screen.findByText(/Connect ClickHouse before running its datasets/);
  expect((continueButton() as HTMLButtonElement).disabled).toBe(true);
  const checks = () =>
    fetch.mock.calls.filter(([url]) => url === "/api/onboarding/deployment-status").length;
  const before = checks();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(checks()).toBe(before);
});

it("shows a failed check as an error, not as the last status read", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  let calls = 0;
  vi.stubGlobal(
    "fetch",
    stub(() =>
      ++calls === 1
        ? Response.json(
            readiness({ activeReleaseIdentity: null, deployed: false, status: "waiting" }),
          )
        : Response.json({ error: "Unavailable" }, { status: 503 }),
    ),
  );
  render(<DatasetsOnboardingPage />);
  await screen.findByText(/Waiting for your first deployment/);
  // One failure is retried; repeated failures show the error.
  await vi.advanceTimersByTimeAsync(3_000 + 1_000 + 2_000 + 4_000);
  expect(await screen.findByText("Could not check deployment status.")).toBeTruthy();
  expect(screen.queryByText(/Published release:/)).toBeNull();
});

it("uses the shared onboarding back control, back to the setup choice", async () => {
  vi.stubGlobal(
    "fetch",
    stub(() =>
      Response.json(readiness({ connectionConfigured: false, status: "needs-connection" })),
    ),
  );
  render(<DatasetsOnboardingPage />);
  const back = await screen.findByRole("link", { name: "Back" });
  expect(back.hasAttribute("data-onboarding-back")).toBe(true);
  expect(back.getAttribute("href")).toBe("/onboarding/model");
});

it("says when the project could not be loaded, and loads it again", async () => {
  let failed = false;
  const ready = stub(() => Response.json(readiness({})));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url === "/api/onboarding/deployment-status" || failed) return ready(url);
      failed = true;
      return Response.json({ error: "Could not load the project." }, { status: 500 });
    }),
  );
  render(<DatasetsOnboardingPage />);
  expect(await screen.findByText("Could not load the project.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(screen.queryByText("Could not load the project.")).toBeNull());
  expect(screen.getAllByText(/acme:analytics/).length).toBeGreaterThan(0);
});
