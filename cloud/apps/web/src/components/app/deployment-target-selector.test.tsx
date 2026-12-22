// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";
import { DeploymentTargetSelector } from "./deployment-target-selector";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const target = (id: string, name: string) =>
  ({
    project: {
      id,
      name,
      slug: id,
      protocolName: id,
      endpointSlug: id,
      currentRevision: null,
    },
    target: {},
  }) as unknown as ProvisionedDeploymentTarget;

const renderSelector = () =>
  render(
    <DeploymentTargetSelector
      targets={[target("p1", "Analytics"), target("p2", "Billing")]}
      selectedProjectId="p1"
      connectedProjectIds={[]}
      canCreate
    />,
  );

it("creates one project however often the form is submitted while it runs", async () => {
  let finish!: (response: Response) => void;
  const fetcher = vi.fn(() => new Promise<Response>((done) => (finish = done)));
  vi.stubGlobal("fetch", fetcher);
  const user = userEvent.setup();
  renderSelector();
  await user.click(screen.getByRole("button", { name: "Select project" }));
  await user.click(await screen.findByRole("button", { name: /New project/ }));
  await user.type(screen.getByLabelText("Project name"), "Ops");
  const form = screen.getByLabelText("Project name").closest("form")!;
  fireEvent.submit(form);
  fireEvent.submit(form);
  expect(fetcher).toHaveBeenCalledOnce();
  finish(Response.json({ error: "Name taken." }, { status: 409 }));
  expect((await screen.findByRole("alert")).textContent).toContain("Name taken.");
});

it("keeps the switcher locked after a switch succeeds, while the page navigates", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({})),
  );
  const user = userEvent.setup();
  renderSelector();
  await user.click(screen.getByRole("button", { name: "Select project" }));
  await user.click(await screen.findByRole("button", { name: /Billing/ }));
  await vi.waitFor(() =>
    expect(
      (screen.getByRole("button", { name: "Select project" }) as HTMLButtonElement).disabled,
    ).toBe(true),
  );
  // Until the reload lands the page is still Analytics', so the trigger says so.
  const trigger = screen.getByRole("button", { name: "Select project" });
  expect(trigger.getAttribute("aria-busy")).toBe("true");
  expect(trigger.textContent).toContain("Analytics");
  expect(trigger.textContent).toContain("Switching…");
  expect(trigger.textContent).not.toContain("Billing");
});
