// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type { DraftWorkingCopy } from "../use-draft-working-copy";
import { ChecksCard } from "./checks-card";

afterEach(cleanup);

it("can be dismissed when the checks themselves couldn't run", async () => {
  const setPublishError = vi.fn();
  const model = {
    publishError: "Could not run the checks.",
    setPublishError,
    checked: null,
    state: { draft: { datasets: [] } },
  } as unknown as DraftWorkingCopy;
  render(<ChecksCard model={model} onFixWithAI={vi.fn()} />);
  expect(screen.queryByRole("button", { name: "Fix with AI" })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  expect(setPublishError).toHaveBeenCalledWith(null);
});
