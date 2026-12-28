// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Answer } from "@hypequery/embed/internal/protocol";
import { AnswerMenu } from "@hypequery/embed/internal/ui";
import { EditAnswer } from "./edit-answer";

const api = vi.hoisted(() => ({ readDashboardFields: vi.fn() }));
vi.mock("@/lib/dashboards/client", async (actual) => ({
  ...(await actual<typeof import("@/lib/dashboards/client")>()),
  ...api,
}));

const answer = {
  answerId: "toolu_1",
  title: "Revenue by month",
  dataset: "orders",
  query: { measures: ["revenue"], by: "month" },
  chart: { type: "bar", x: "month", y: ["revenue"] },
} as Answer;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("is an item in the card's menu that says, in the menu, why the editor can't open", async () => {
  api.readDashboardFields.mockResolvedValue({ ok: false, status: 503, message: "No fields yet." });
  const user = userEvent.setup();
  render(
    <AnswerMenu>
      <EditAnswer answer={answer} onChange={vi.fn()} />
    </AnswerMenu>,
  );
  await user.click(screen.getByRole("button", { name: "More actions" }));
  await user.click(await screen.findByRole("menuitem", { name: "Edit chart, fields or filters" }));
  // The menu stays open to say so, where the person is looking.
  expect(
    (await screen.findByRole("menuitem", { name: /Edit chart, fields or filters/ })).textContent,
  ).toContain("No fields yet.");
  expect(screen.getByRole("menu", { name: "More actions" })).toBeTruthy();
});
