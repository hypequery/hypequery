// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { TenantLimits } from "./tenant-limits";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const defaults = {
  requestsPerMinute: 300,
  dailyExecutions: 20_000,
  chatTokensPerMonth: 10_000_000,
};

function server(
  limits = {
    requestsPerMinute: null as number | null,
    dailyExecutions: null as number | null,
    chatTokensPerMonth: null as number | null,
  },
) {
  const sent: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body)) as typeof limits;
        sent.push(body);
        return Response.json({ limits: body, defaults });
      }
      return Response.json({ limits, defaults });
    }),
  );
  return sent;
}

describe("TenantLimits", () => {
  it("shows the defaults and saves a blank field as the default", async () => {
    const sent = server();
    render(<TenantLimits canManage />);
    const rate = await screen.findByLabelText("Queries a minute, per customer");
    expect(rate).toHaveProperty("placeholder", "Default: 300");
    expect(screen.getByLabelText("Queries a day (UTC), per customer")).toHaveProperty(
      "placeholder",
      "Default: 20,000",
    );

    await userEvent.type(rate, "60");
    await userEvent.click(screen.getByRole("button", { name: "Save limits" }));
    await vi.waitFor(() => expect(toast.success).toHaveBeenCalledWith("Limits saved"));
    expect(sent).toEqual([
      { requestsPerMinute: 60, dailyExecutions: null, chatTokensPerMonth: null },
    ]);
  });

  it("saves the embedded chat allowance with the query limits", async () => {
    const sent = server();
    render(<TenantLimits canManage />);
    const tokens = await screen.findByLabelText("Embedded chat tokens a month (UTC), per customer");
    expect(tokens).toHaveProperty("placeholder", "Default: 10,000,000");
    await userEvent.type(tokens, "2,500,000");
    await userEvent.click(screen.getByRole("button", { name: "Save limits" }));
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent).toEqual([
      { requestsPerMinute: null, dailyExecutions: null, chatTokensPerMonth: 2_500_000 },
    ]);
  });

  it("refuses a value that isn't a whole number before sending it", async () => {
    const sent = server();
    render(<TenantLimits canManage />);
    await userEvent.type(await screen.findByLabelText("Queries a day (UTC), per customer"), "0");
    await userEvent.click(screen.getByRole("button", { name: "Save limits" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/whole numbers/);
    expect(sent).toEqual([]);
  });

  it("is read-only for members who can't manage Customer access", async () => {
    server({ requestsPerMinute: 60, dailyExecutions: 500, chatTokensPerMonth: 2_000_000 });
    render(<TenantLimits canManage={false} />);
    const rate = await screen.findByLabelText("Queries a minute, per customer");
    expect(rate).toHaveProperty("value", "60");
    expect(rate).toHaveProperty("disabled", true);
    expect(
      screen.getByLabelText("Embedded chat tokens a month (UTC), per customer"),
    ).toHaveProperty("value", "2000000");
    expect(screen.queryByRole("button", { name: "Save limits" })).toBeNull();
  });

  it("offers another try when the limits can't be read", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ error: "Try later." }, { status: 503 }))
      .mockResolvedValueOnce(
        Response.json({
          limits: { requestsPerMinute: 60, dailyExecutions: null, chatTokensPerMonth: null },
          defaults,
        }),
      );
    vi.stubGlobal("fetch", fetch);
    render(<TenantLimits canManage />);
    expect((await screen.findByRole("alert")).textContent).toContain("Try later.");
    await userEvent.click(screen.getByRole("button", { name: /retry|try again/i }));
    expect(await screen.findByDisplayValue("60")).toBeTruthy();
  });
});
