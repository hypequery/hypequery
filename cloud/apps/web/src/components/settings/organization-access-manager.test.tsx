// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";

const auth = vi.hoisted(() => ({
  removeMember: vi.fn(),
  updateMemberRole: vi.fn(),
}));
vi.mock("@/lib/client/auth-client", () => ({
  authClient: {
    organization: {
      removeMember: auth.removeMember,
      updateMemberRole: auth.updateMemberRole,
      inviteMember: vi.fn(),
      cancelInvitation: vi.fn(),
    },
  },
}));

import { OrganizationAccessManager } from "./organization-access-manager";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const members = [
  { id: "m-owner", userId: "u-owner", name: "Olive", email: "olive@acme.com", role: "owner" },
  { id: "m-admin", userId: "u-admin", name: "Ada", email: "ada@acme.com", role: "admin" },
  { id: "m-dev", userId: "u-dev", name: "Dev", email: "dev@acme.com", role: "member" },
];

beforeAll(() => {
  HTMLElement.prototype.hasPointerCapture = () => false;
  HTMLElement.prototype.setPointerCapture = () => {};
  HTMLElement.prototype.releasePointerCapture = () => {};
  HTMLElement.prototype.scrollIntoView = () => {};
});

function renderAs(userId: string, role: string) {
  return render(
    <OrganizationAccessManager
      organizationId="org"
      viewer={{ userId, role }}
      initialPolicy={{ inviteMode: "any-email", approvedDomains: [] }}
      initialMembers={members}
      initialInvitations={[]}
    />,
  );
}

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

it("gives an admin a role picker and Remove for others, but not for the owner or themselves", () => {
  renderAs("u-admin", "admin");

  expect(screen.getByRole("combobox", { name: "Role for dev@acme.com" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Options for dev@acme.com" })).toBeTruthy();
  expect(screen.queryByRole("combobox", { name: "Role for olive@acme.com" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Options for olive@acme.com" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Options for ada@acme.com" })).toBeNull();
  expect(screen.getByText("(you)")).toBeTruthy();
});

it("changes a member's role and updates the row after the server accepts it", async () => {
  auth.updateMemberRole.mockResolvedValue({ data: {}, error: null });
  const user = userEvent.setup();
  renderAs("u-owner", "owner");

  await user.click(screen.getByRole("combobox", { name: "Role for dev@acme.com" }));
  await user.click(await screen.findByRole("option", { name: "Admin" }));

  expect(auth.updateMemberRole).not.toHaveBeenCalled();
  const dialog = await screen.findByRole("dialog");
  expect(
    within(dialog).getByText(/Full product, customer, key, member and billing access/),
  ).toBeTruthy();
  await user.click(within(dialog).getByRole("button", { name: "Change role" }));

  expect(auth.updateMemberRole).toHaveBeenCalledWith({
    organizationId: "org",
    memberId: "m-dev",
    role: "admin",
  });
  await vi.waitFor(() => expect(toast.success).toHaveBeenCalledWith("dev@acme.com is now Admin"));
  expect(screen.getByRole("combobox", { name: "Role for dev@acme.com" }).textContent).toContain(
    "Admin",
  );
});

it("keeps the current role and shows the server's reason when a role change is refused", async () => {
  auth.updateMemberRole.mockResolvedValue({
    data: null,
    error: { message: "You are not allowed to update this member" },
  });
  const user = userEvent.setup();
  renderAs("u-owner", "owner");

  const role = screen.getByRole("combobox", { name: "Role for dev@acme.com" });
  await user.click(role);
  await user.click(await screen.findByRole("option", { name: "Admin" }));
  await user.click(
    within(await screen.findByRole("dialog")).getByRole("button", { name: "Change role" }),
  );

  expect(await screen.findByText("You are not allowed to update this member")).toBeTruthy();
  expect(role.textContent).toContain("Developer");
});

it("removes a member only after confirming, and says what keeps working", async () => {
  auth.removeMember.mockResolvedValue({ data: {}, error: null });
  const user = userEvent.setup();
  renderAs("u-owner", "owner");

  await user.click(screen.getByRole("button", { name: "Options for dev@acme.com" }));
  await user.click(await screen.findByRole("menuitem", { name: "Remove dev@acme.com" }));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText(/keys they created keep working/)).toBeTruthy();
  expect(auth.removeMember).not.toHaveBeenCalled();

  await user.click(within(dialog).getByRole("button", { name: "Remove" }));
  expect(auth.removeMember).toHaveBeenCalledWith({
    organizationId: "org",
    memberIdOrEmail: "m-dev",
  });
  await vi.waitFor(() => expect(screen.queryByText("dev@acme.com")).toBeNull());
  expect(toast.success).toHaveBeenCalledWith("dev@acme.com removed");
});

it("keeps the member and shows the server's reason when removal is refused", async () => {
  auth.removeMember.mockResolvedValue({
    data: null,
    error: { message: "You cannot leave the organization as the only owner" },
  });
  const user = userEvent.setup();
  renderAs("u-owner", "owner");

  await user.click(screen.getByRole("button", { name: "Options for ada@acme.com" }));
  await user.click(await screen.findByRole("menuitem", { name: "Remove ada@acme.com" }));
  const dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: "Remove" }));

  expect(await within(dialog).findByRole("alert")).toBeTruthy();
  expect(screen.getAllByText("ada@acme.com").length).toBeGreaterThan(0);
});

it("unlocks the row and says so as an error when the role change throws", async () => {
  auth.updateMemberRole.mockRejectedValue(new Error("Network down"));
  const user = userEvent.setup();
  renderAs("u-owner", "owner");

  const role = screen.getByRole("combobox", { name: "Role for dev@acme.com" });
  await user.click(role);
  await user.click(await screen.findByRole("option", { name: "Admin" }));
  await user.click(
    within(await screen.findByRole("dialog")).getByRole("button", { name: "Change role" }),
  );

  expect((await screen.findByRole("alert")).textContent).toContain("Network down");
  expect((role as HTMLButtonElement).disabled).toBe(false);
});

it("cancels a proposed role change without calling the server", async () => {
  const user = userEvent.setup();
  renderAs("u-owner", "owner");

  await user.click(screen.getByRole("combobox", { name: "Role for dev@acme.com" }));
  await user.click(await screen.findByRole("option", { name: "Admin" }));
  await user.click(
    within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancel" }),
  );
  expect(auth.updateMemberRole).not.toHaveBeenCalled();
  expect(screen.getByRole("combobox", { name: "Role for dev@acme.com" }).textContent).toContain(
    "Developer",
  );
});
