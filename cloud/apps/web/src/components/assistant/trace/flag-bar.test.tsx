// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { FlagBar } from "./flag-bar";

afterEach(cleanup);

describe("Report a problem", () => {
  it("tells the member the team will see the question and the answer", () => {
    render(
      <FlagBar
        label="Reading: revenue"
        partId="measure:revenue"
        reason={null}
        onReason={() => undefined}
        onClear={() => undefined}
      />,
    );
    expect(
      screen.getByText("Your question and this answer will be sent to your team."),
    ).toBeTruthy();
  });
});
