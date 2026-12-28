// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { SignInMethodsProvider } from "@/components/auth/sign-in-methods";
import type { SignInMethods } from "@/lib/sign-in/config";
import { DeviceSignInNote } from "./device-sign-in-note";

afterEach(cleanup);

const methods: SignInMethods = {
  password: true,
  magicLink: false,
  signUp: true,
  passwordReset: false,
  providers: [],
  hosted: false,
};

it.each([
  [true, true],
  [false, false],
])("mentions a sign-in email only when one is sent (%s)", (magicLink, mentioned) => {
  render(
    <SignInMethodsProvider methods={{ ...methods, magicLink }}>
      <DeviceSignInNote />
    </SignInMethodsProvider>,
  );
  expect(screen.queryByText(/sign-in email/) !== null).toBe(mentioned);
  expect(screen.getByText(/from your own terminal/)).toBeTruthy();
});
