import { describe, expect, it } from "vitest";

import {
  SIGNUP_DISABLED,
  SIGNUP_DISABLED_MESSAGE,
  SSO_REQUIRED,
  SSO_REQUIRED_MESSAGE,
  signInRefusalMessage,
} from "./refusals";

describe("signInRefusalMessage", () => {
  it.each([
    [null, null],
    [SIGNUP_DISABLED, SIGNUP_DISABLED_MESSAGE],
    [SSO_REQUIRED, SSO_REQUIRED_MESSAGE],
    ["INVALID_TOKEN", "That link has expired or was already used. Ask for a new one."],
    ["TOKEN_EXPIRED", "That link has expired or was already used. Ask for a new one."],
  ])("explains %s", (code, message) => {
    expect(signInRefusalMessage(code)).toBe(message);
  });

  it("never repeats a code it doesn't know, which anyone can put in the URL", () => {
    expect(signInRefusalMessage("Call 555-0100 to unlock your account")).toBe("Try again.");
  });
});
