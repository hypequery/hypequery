// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
const toast = vi.hoisted(() => ({ success: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
import { AssistantSampleSettings } from "./assistant-sample-settings";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const contact = {
  table: "events",
  column: "contact",
  detected: true,
  patterns: ["email"],
  samples: ["alice@example.com"],
  sampled: true,
};
const region = {
  table: "events",
  column: "region",
  detected: false,
  patterns: [],
  samples: ["EMEA"],
  sampled: true,
};

describe("example values the assistant may read", () => {
  it("shows the effective choice read-only to a developer", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ canManage: false, policy: { mode: "detected", overrides: [] } }),
      })),
    );
    render(<AssistantSampleSettings connected={true} />);
    await screen.findByText("An organisation admin can change these choices.");
    const recommended = screen.getByRole("radio", { name: /All but personal-looking columns/ });
    expect((recommended as HTMLButtonElement).disabled).toBe(true);
  });

  it("lists the columns held back first and saves a column's choice at once", async () => {
    const fetcher = vi.fn(async (_url: unknown, options?: RequestInit) => ({
      ok: true,
      json: async () =>
        options?.method === "POST"
          ? { columns: [contact, region] }
          : options?.method === "PATCH"
            ? { policy: JSON.parse(String(options.body)) }
            : { canManage: true, policy: { mode: "detected", overrides: [] } },
    }));
    vi.stubGlobal("fetch", fetcher);
    render(<AssistantSampleSettings connected={true} />);
    fireEvent.click(await screen.findByRole("button", { name: "Choose columns" }));
    await screen.findByText("alice@example.com");
    expect(screen.getByText("1 column looks personal")).toBeTruthy();
    expect(screen.getByText("EMEA")).toBeTruthy();
    const checkbox = screen.getByRole("checkbox", { name: "Send examples from events.contact" });
    expect((checkbox as HTMLInputElement).checked).toBe(false);
    fireEvent.click(checkbox);
    await waitFor(() =>
      expect(fetcher.mock.calls.some(([, options]) => options?.method === "PATCH")).toBe(true),
    );
    const saved = fetcher.mock.calls.find(([, options]) => options?.method === "PATCH")![1]!;
    expect(JSON.parse(String(saved.body))).toEqual({
      mode: "detected",
      overrides: [{ table: "events", column: "contact", send: true }],
    });
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Example values saved", { id: "example-values" }),
    );
  });

  it("keeps Choose columns on the page when no column is read", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ canManage: true, policy: { mode: "none", overrides: [] } }),
      })),
    );
    render(<AssistantSampleSettings connected={true} />);
    await screen.findByText("Not used with “None”.");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Choose columns" }).disabled).toBe(
      true,
    );
  });
});
