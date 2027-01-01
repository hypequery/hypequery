// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { KeyPolicy } from "@/lib/gateway-credentials/key-policy";
import { KeyAccessFields, type KeyClaims } from "./key-access-fields";

afterEach(cleanup);

const policy: KeyPolicy = {
  datasets: [
    { name: "revenue", public: false, roles: ["finance"], scopes: [], customerScoped: false },
  ],
  roles: ["finance"],
  scopes: [],
};

function Harness({
  initial,
  onChange,
}: {
  initial: KeyClaims;
  onChange: (next: KeyClaims) => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <KeyAccessFields
      idPrefix="test"
      policy={policy}
      value={value}
      onChange={(next) => {
        setValue(next);
        onChange(next);
      }}
      disabled={false}
    />
  );
}

describe("KeyAccessFields", () => {
  it("keeps saved claims the release doesn't use when another is picked", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness initial={{ roles: ["legacy"], scopes: [] }} onChange={onChange} />);
    const roles = screen.getByRole("button", { name: "Roles" });
    expect(roles.textContent).toContain("legacy");
    expect(screen.getByText(/No published dataset uses/)).toBeTruthy();
    expect(screen.getByText(/Can't call 1 of 1 datasets/)).toBeTruthy();
    await user.click(roles);
    await user.click(await screen.findByRole("checkbox", { name: "finance" }));
    expect(onChange).toHaveBeenLastCalledWith({ roles: ["legacy", "finance"], scopes: [] });
    // It can call every dataset now: nothing to list.
    expect(screen.queryByText(/Can't call/)).toBeNull();
  });

  it("adds a role a release hasn't published yet, typed into the dropdown", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness initial={{ roles: [], scopes: [] }} onChange={onChange} />);
    await user.click(screen.getByRole("button", { name: "Roles" }));
    await user.type(await screen.findByRole("textbox", { name: "Search roles" }), "analyst");
    await user.click(screen.getByRole("button", { name: "Add analyst" }));
    expect(onChange).toHaveBeenLastCalledWith({ roles: ["analyst"], scopes: [] });
    // Not a valid claim: nothing to add.
    await user.type(screen.getByRole("textbox", { name: "Search roles" }), "a b");
    expect(screen.queryByRole("button", { name: /^Add/ })).toBeNull();
  });
});
