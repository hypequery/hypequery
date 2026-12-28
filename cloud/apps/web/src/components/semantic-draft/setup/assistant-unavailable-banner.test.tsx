// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { AssistantUnavailableBanner } from "./assistant-unavailable-banner";

afterEach(cleanup);

describe("AssistantUnavailableBanner", () => {
  it("says what is missing and links both ways to go on without it", () => {
    render(<AssistantUnavailableBanner message="No key." modelHref="/datasets?draft=d1" />);
    expect(screen.getByText("No key.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "add datasets by hand" }).getAttribute("href")).toBe(
      "/datasets?draft=d1",
    );
    expect(
      screen.getByRole("link", { name: "deploy a model from code" }).getAttribute("href"),
    ).toBe("/onboarding/datasets");
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
  });

  it("doesn't link the Data Model page to itself", () => {
    render(<AssistantUnavailableBanner message="No key." />);
    expect(screen.queryByRole("link", { name: "add datasets by hand" })).toBeNull();
  });
});
