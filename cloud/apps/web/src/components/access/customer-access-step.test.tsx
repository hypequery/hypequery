// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";

const step = vi.hoisted(() => ({ done: vi.fn() as (done: boolean) => void }));
vi.mock("./customer-access", () => ({
  CustomerAccess: ({ onSettledChange }: { onSettledChange: (done: boolean) => void }) => {
    step.done = onSettledChange;
    return <p>customer access</p>;
  },
}));
import { CustomerAccessStep } from "./customer-access-step";

afterEach(cleanup);

describe("Customer access onboarding step", () => {
  it("holds Finish until which data is per customer is settled, and lets it be skipped", () => {
    render(<CustomerAccessStep canView canManage />);
    expect(screen.getByRole("button", { name: /Finish/ }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("link", { name: "Skip for now" }).getAttribute("href")).toBe(
      "/datasets",
    );
    act(() => step.done(true));
    expect(screen.getByRole("link", { name: /Finish/ }).getAttribute("href")).toBe("/datasets");
    expect(screen.getByRole("link", { name: /Back/ }).getAttribute("href")).toBe(
      "/onboarding/datasets",
    );
  });

  it("lets members who can't see it finish", () => {
    render(<CustomerAccessStep canView={false} canManage={false} />);
    expect(screen.queryByText("customer access")).toBeNull();
    expect(screen.getByRole("link", { name: /Finish/ })).toBeTruthy();
  });
});
