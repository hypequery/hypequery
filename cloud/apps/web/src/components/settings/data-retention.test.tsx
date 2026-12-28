// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RetentionForm } from "@/ee/data-retention/retention-form";
import { SavedRetention } from "./saved-retention";

const NOTHING_SET = { requestLogs: null, chats: null, auditLog: null };
let sent: Record<string, unknown>[] = [];
let answers: Response[] = [];

beforeEach(() => {
  sent = [];
  answers = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      const { confirmDeletion, ...changes } = JSON.parse(String(init?.body));
      sent.push({ ...changes, confirmDeletion });
      return answers.shift() ?? Response.json({ settings: { ...NOTHING_SET, ...changes } });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const field = (name: string) => screen.getByLabelText(`${name} (days)`);
const save = () => screen.getByRole("button", { name: "Save" });

it("saves a longer period straight away, sending only what changed", async () => {
  const user = userEvent.setup();
  render(<RetentionForm settings={NOTHING_SET} />);
  expect(save()).toHaveProperty("disabled", true);
  await user.type(field("Request logs"), "30");
  await user.click(save());
  expect((await screen.findByRole("status")).textContent).toContain("Saved.");
  expect(sent).toEqual([{ requestLogs: 30, confirmDeletion: false }]);
});

it("says what a shorter period deletes, and saves only once that is confirmed", async () => {
  const user = userEvent.setup();
  render(<RetentionForm settings={{ ...NOTHING_SET, chats: 200 }} />);
  await user.type(field("Request logs"), "3");
  await user.clear(field("Chats"));
  await user.click(save());
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain("Permanently delete older data?");
  expect(dialog.textContent).toContain("can't be undone");
  expect(within(dialog).getAllByRole("listitem")).toHaveLength(2);
  expect(dialog.textContent).toContain("3 days");
  expect(dialog.textContent).toContain("90 days");
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(sent).toEqual([]);

  await user.click(save());
  await user.click(await screen.findByRole("button", { name: "Save and delete" }));
  expect((await screen.findByRole("status")).textContent).toContain("Saved.");
  expect(sent).toEqual([{ requestLogs: 3, chats: null, confirmDeletion: true }]);
});

it("asks when the server finds a period shorter than the page knew", async () => {
  answers = [Response.json({ error: "Shorter.", shortened: ["requestLogs"] }, { status: 409 })];
  const user = userEvent.setup();
  render(<RetentionForm settings={NOTHING_SET} />);
  await user.type(field("Request logs"), "30");
  await user.click(save());
  await user.click(await screen.findByRole("button", { name: "Save and delete" }));
  await screen.findByText("Saved.");
  expect(sent.map((body) => body.confirmDeletion)).toEqual([false, true]);
});

it("won't send a number outside the range", async () => {
  const user = userEvent.setup();
  render(<RetentionForm settings={NOTHING_SET} />);
  await user.type(field("Audit log"), "30");
  expect(screen.getByText("Enter whole days from 90 to 3650, or leave it blank.")).toBeTruthy();
  expect(save()).toHaveProperty("disabled", true);
});

it("without the feature, offers only a way back to the default, asked first when shorter", async () => {
  const user = userEvent.setup();
  render(<SavedRetention settings={{ ...NOTHING_SET, requestLogs: 30, chats: 30 }} />);
  expect(screen.queryByRole("textbox")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Return request logs to 7 days" }));
  await user.click(await screen.findByRole("button", { name: "Save and delete" }));
  await screen.findByText("Saved.");
  expect(sent).toEqual([{ requestLogs: null, confirmDeletion: true }]);
});
