import { describe, expect, it } from "vitest";
import { isPlanLimitError } from "./assistant-chat";

describe("isPlanLimitError", () => {
  it("recognises trial and paid-plan billing refusals", () => {
    expect(
      isPlanLimitError(
        "Your free trial's $5 of AI credit is used up. An organisation Admin can upgrade to Build or Scale, or book a call to extend the trial: https://cal.com/luke-reilly-jdi9su/hypequery-chat",
      ),
    ).toBe(true);
    expect(
      isPlanLimitError(
        "Your organisation has used this month's $50 of AI credit on the Scale plan. Contact hypequery about an Enterprise plan for more.",
      ),
    ).toBe(true);
  });

  it("leaves ordinary chat failures on the standard error notice", () => {
    expect(isPlanLimitError("The assistant could not respond. Try again.")).toBe(false);
  });
});
