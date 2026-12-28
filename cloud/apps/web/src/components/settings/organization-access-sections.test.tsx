// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

import { OrganizationPeople } from "./organization-access-sections";

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function copyLink(writeText: () => Promise<void>) {
  const user = userEvent.setup();
  const copy = vi.spyOn(navigator.clipboard, "writeText").mockImplementation(writeText);
  render(
    <OrganizationPeople
      viewer={{ userId: "u-1", role: "owner" }}
      members={[]}
      invitations={[
        { id: "inv 1", email: "new@acme.test", role: "member", expiresAt: "2027-01-01T00:00:00Z" },
      ]}
      cancelling={() => false}
      changingRole={() => false}
      onCancel={vi.fn()}
      onChangeRole={vi.fn()}
      onRemove={vi.fn()}
    />,
  );
  await user.click(screen.getByRole("button", { name: "Options for invitation to new@acme.test" }));
  await user.click(await screen.findByRole("menuitem", { name: /Copy invitation link/ }));
  return copy;
}

const LINK = `${window.location.origin}/accept-invitation?invitationId=inv%201`;

it("copies an invitation's link and says so", async () => {
  const copy = await copyLink(async () => {});
  expect(copy).toHaveBeenCalledWith(LINK);
  await vi.waitFor(() => expect(toast.success).toHaveBeenCalledWith("Invitation link copied"));
});

it("shows the link to copy by hand when the browser refuses", async () => {
  await copyLink(() => Promise.reject(new DOMException("Denied", "NotAllowedError")));
  await vi.waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(expect.any(String), { description: LINK }),
  );
});
