// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mocks = vi.hoisted(() => ({ signUp: vi.fn() }));
vi.mock("@/lib/client/auth-client", () => ({
  authClient: { signUp: { email: mocks.signUp }, signIn: {} },
}));

import { ResetPassword } from "./reset-password";
import { SignInForm } from "./sign-in-form";
import { SignInMethodsProvider } from "./sign-in-methods";

afterEach(cleanup);

describe("SignInForm", () => {
  it("sends a new account's confirmation link back to where sign-up was going", async () => {
    // With mail, sign-up returns no session until the address is confirmed.
    mocks.signUp.mockResolvedValue({ data: { token: null }, error: null });
    const invitation = "/accept-invitation?invitationId=inv_1";
    const user = userEvent.setup();
    render(
      <SignInMethodsProvider
        methods={{
          password: true,
          magicLink: true,
          signUp: true,
          passwordReset: true,
          providers: [],
          hosted: false,
        }}
      >
        <SignInForm
          title="Accept your invitation"
          description=""
          cta="Continue"
          callbackURL={invitation}
          newUserCallbackURL={invitation}
        />
      </SignInMethodsProvider>,
    );
    await user.click(screen.getByRole("button", { name: "Create an account" }));
    await user.type(screen.getByLabelText("Email"), "ada@acme.test");
    await user.type(screen.getByLabelText("Password"), "long-enough-password");
    await user.click(screen.getByRole("button", { name: /Create account/ }));

    expect(mocks.signUp).toHaveBeenCalledWith(expect.objectContaining({ callbackURL: invitation }));
    expect(await screen.findByText("Check your email")).toBeTruthy();
  });
});

describe("ResetPassword", () => {
  it("says so when the emailed link has expired", () => {
    render(<ResetPassword token={null} expired />);
    expect(screen.getByText(/expired or was already used/)).toBeTruthy();
  });
});
