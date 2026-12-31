// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("./customer-access", () => ({ CustomerAccess: () => <p>customer access</p> }));
import { CustomerAccessStep } from "./customer-access-step";

afterEach(cleanup);

describe("Customer access onboarding step", () => {
  it("can be finished whatever is set up", () => {
    render(<CustomerAccessStep canView canManage />);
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
