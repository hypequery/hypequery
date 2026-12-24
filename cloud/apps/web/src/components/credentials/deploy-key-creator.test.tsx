// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DeployKeyCreator } from "./deploy-key-creator";

const createDeployKey = vi.hoisted(() => vi.fn());
vi.mock("./keys-api", () => ({ keysApi: { createDeployKey } }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const create = () => userEvent.click(screen.getByRole("button", { name: "Create key" }));

it("asks for a name, says why a key could not be made, then shows it once", async () => {
  createDeployKey
    .mockRejectedValueOnce(new Error("Only admins can create keys."))
    .mockResolvedValueOnce({ token: "example-token" });
  render(<DeployKeyCreator />);
  await create();
  expect(await screen.findByText("Enter a key name.")).toBeTruthy();
  expect(createDeployKey).not.toHaveBeenCalled();

  await userEvent.type(screen.getByRole("textbox", { name: "Name" }), "CI");
  await create();
  expect(await screen.findByText("Only admins can create keys.")).toBeTruthy();
  await create();
  expect(await screen.findByText(/example-token/)).toBeTruthy();
  expect(createDeployKey).toHaveBeenLastCalledWith("CI");
  expect(screen.queryByRole("button", { name: "Create key" })).toBeNull();
});
