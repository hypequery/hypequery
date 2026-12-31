// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";

const navigation = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => navigation }));

import { OrganizationSettings } from "./organization-settings";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

beforeAll(() => {
  HTMLElement.prototype.hasPointerCapture = () => false;
  HTMLElement.prototype.setPointerCapture = () => {};
  HTMLElement.prototype.releasePointerCapture = () => {};
  HTMLElement.prototype.scrollIntoView = () => {};
});

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(cleanup);

function renderSettings() {
  return render(
    <OrganizationSettings
      initialIdentity={{ name: "Acme", slug: "acme" }}
      initialPolicy={{ inviteMode: "any-email", approvedDomains: [] }}
    />,
  );
}

it("saves a display-name change without asking to confirm the unchanged slug", async () => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(
    Response.json({ organization: { name: "Acme Inc", slug: "acme" } }),
  );
  const user = userEvent.setup();
  renderSettings();
  await user.clear(screen.getByLabelText("Name"));
  await user.type(screen.getByLabelText("Name"), "Acme Inc");
  await user.click(screen.getByRole("button", { name: "Save organisation" }));

  expect(screen.queryByRole("dialog")).toBeNull();
  expect(fetch).toHaveBeenCalledWith(
    "/v1/org",
    expect.objectContaining({
      method: "PATCH",
      body: JSON.stringify({ name: "Acme Inc", slug: "acme", confirm: false }),
    }),
  );
  await vi.waitFor(() => expect(toast.success).toHaveBeenCalledWith("Organisation saved"));
  expect(navigation.refresh).toHaveBeenCalled();
});

it("explains and confirms a slug change before saving it", async () => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(
    Response.json({ organization: { name: "Acme", slug: "acme-inc" } }),
  );
  const user = userEvent.setup();
  renderSettings();
  await user.clear(screen.getByLabelText("Slug"));
  await user.type(screen.getByLabelText("Slug"), "acme-inc");
  await user.click(screen.getByRole("button", { name: "Save organisation" }));

  expect(fetch).not.toHaveBeenCalled();
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText(/existing projects keep their API addresses/i)).toBeTruthy();
  await user.click(within(dialog).getByRole("button", { name: "Change slug" }));
  expect(fetch).toHaveBeenCalledWith(
    "/v1/org",
    expect.objectContaining({
      body: JSON.stringify({ name: "Acme", slug: "acme-inc", confirm: true }),
    }),
  );
});

it("shows the approved domains before they apply, and saves only a change", () => {
  renderSettings();
  expect(screen.getByLabelText<HTMLTextAreaElement>("Approved domains").disabled).toBe(true);
  for (const name of ["Save organisation", "Save invitation access"])
    expect(screen.getByRole<HTMLButtonElement>("button", { name }).disabled).toBe(true);
});

it("edits and saves approved invitation domains", async () => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(
    Response.json({
      policy: { inviteMode: "approved-domains", approvedDomains: ["acme.com", "team.test"] },
    }),
  );
  const user = userEvent.setup();
  renderSettings();
  await user.click(screen.getByRole("combobox", { name: "Who can be invited" }));
  await user.click(await screen.findByRole("option", { name: "Only approved domains" }));
  await user.type(screen.getByLabelText("Approved domains"), "Acme.com, team.test");
  await user.click(screen.getByRole("button", { name: "Save invitation access" }));

  expect(fetch).toHaveBeenCalledWith(
    "/v1/org/access-policy",
    expect.objectContaining({
      method: "PUT",
      body: JSON.stringify({
        inviteMode: "approved-domains",
        approvedDomains: ["acme.com", "team.test"],
      }),
    }),
  );
  await vi.waitFor(() => expect(toast.success).toHaveBeenCalledWith("Invitation access saved"));
});

it("refuses entries that aren't domains instead of saving without them", async () => {
  vi.spyOn(globalThis, "fetch");
  const user = userEvent.setup();
  renderSettings();
  await user.click(screen.getByRole("combobox", { name: "Who can be invited" }));
  await user.click(await screen.findByRole("option", { name: "Only approved domains" }));
  await user.type(screen.getByLabelText("Approved domains"), "acme.com, gmail");
  await user.click(screen.getByRole("button", { name: "Save invitation access" }));

  expect(await screen.findByText("Not a domain: gmail.")).toBeTruthy();
  expect(fetch).not.toHaveBeenCalled();
  expect(screen.getByLabelText<HTMLTextAreaElement>("Approved domains").value).toBe(
    "acme.com, gmail",
  );
});

it("asks for a name of at least 2 characters before saving", async () => {
  vi.spyOn(globalThis, "fetch");
  const user = userEvent.setup();
  renderSettings();
  await user.clear(screen.getByLabelText("Name"));
  await user.type(screen.getByLabelText("Name"), "A");
  await user.click(screen.getByRole("button", { name: "Save organisation" }));

  expect(await screen.findByText("Use at least 2 characters for the name.")).toBeTruthy();
  expect(fetch).not.toHaveBeenCalled();
});
