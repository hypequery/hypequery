// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EmbedClient } from "./client";
import { AnswerCard, EmbedChat, describeQuery } from "./components";
import { EmbedProvider } from "./context";
import type { Answer, HostEvent, TurnEvent } from "./protocol";

afterEach(cleanup);

const answer: Answer = {
  answerId: "a1",
  title: "Shipments by carrier",
  dataset: "shipments",
  query: { measures: ["shipments"], dimensions: ["carrier"] },
  chart: { type: "bar", x: "carrier", y: ["shipments"] },
};

function fakeClient(turn: TurnEvent[] = []) {
  return {
    getCatalog: vi.fn(async () => ({
      datasets: [],
      permissions: { starterPrompts: [], allowExport: false, showQuery: true },
    })),
    getThread: vi.fn(async () => ({ id: "t1", title: "t", items: [] })),
    sendMessage: vi.fn(async function* () {
      yield* turn;
    }),
    runQuery: vi.fn(async () => [
      { carrier: "DHL", shipments: 12 },
      { carrier: "UPS", shipments: 7 },
    ]),
    // A table runs on the server as a dashboard tile does: one page.
    runDraftTile: vi.fn(async () => ({
      rows: [
        { carrier: "DHL", shipments: 12 },
        { carrier: "UPS", shipments: 7 },
      ],
      page: { offset: 0, limit: 50, hasMore: false },
      notes: [],
    })),
    identityVersion: 0,
    onIdentityChange: () => () => {},
  } as unknown as EmbedClient & {
    sendMessage: ReturnType<typeof vi.fn>;
    runQuery: ReturnType<typeof vi.fn>;
  };
}

describe("embed components", () => {
  it("asks a starter prompt, streams the reply and shows an answer card from real rows", async () => {
    const client = fakeClient([
      { type: "activity", label: "Running a query" },
      { type: "answer", rowCount: 2, ...answer },
      { type: "text", delta: "DHL ships the most." },
      { type: "done" },
    ]);
    const events: HostEvent[] = [];
    render(
      <EmbedProvider client={client} onEvent={(event) => events.push(event)}>
        <EmbedChat threadId="t1" starterPrompts={["Which carriers ship most?"]} />
      </EmbedProvider>,
    );
    await userEvent.click(await screen.findByRole("button", { name: "Which carriers ship most?" }));
    expect(client.sendMessage).toHaveBeenCalledWith(
      "t1",
      "Which carriers ship most?",
      expect.any(AbortSignal),
    );
    expect(await screen.findByText("DHL ships the most.")).toBeTruthy();
    expect(await screen.findByRole("img", { name: "Shipments by carrier" })).toBeTruthy();
    expect(client.runQuery).toHaveBeenCalledWith(
      "shipments",
      answer.query,
      expect.any(AbortSignal),
    );
    // The host learns of the answer, without rows.
    expect(events).toEqual([{ type: "answer", threadId: "t1", answer, rowCount: 2 }]);
  });

  it("starts a thread with the first question when none is open", async () => {
    const client = fakeClient([{ type: "text", delta: "Hello." }, { type: "done" }]);
    const created = vi.fn(async () => ({ id: "t2", title: "New", lastActivityAt: "" }));
    Object.assign(client, { createThread: created });
    const onThread = vi.fn();
    render(
      <EmbedProvider client={client}>
        <EmbedChat threadId={null} onThread={onThread} />
      </EmbedProvider>,
    );
    await userEvent.type(screen.getByRole("textbox"), "Hi{Enter}");
    expect(await screen.findByText("Hello.")).toBeTruthy();
    expect(created).toHaveBeenCalledOnce();
    expect(client.sendMessage).toHaveBeenCalledWith("t2", "Hi", expect.any(AbortSignal));
    expect(onThread).toHaveBeenCalledWith("t2", "New");
  });

  it("supports semantic chat slots without the default chat markup", async () => {
    const client = fakeClient();
    let finish!: () => void;
    const waiting = new Promise<void>((resolve) => {
      finish = resolve;
    });
    client.sendMessage.mockImplementation(async function* () {
      yield { type: "activity", label: "Checking orders" } as const;
      await waiting;
      yield { type: "text", delta: "Orders are up." } as const;
      yield {
        type: "dashboard",
        action: "updated",
        dashboardId: "d1",
        title: "Orders",
        revision: 3,
      } as const;
      yield { type: "done" } as const;
    });

    render(
      <EmbedProvider client={client}>
        <EmbedChat
          threadId="t1"
          slots={{
            Composer: ({ submit, running }) => (
              <button type="button" onClick={() => submit("Custom question")}>
                {running ? "Working" : "Custom ask"}
              </button>
            ),
            EmptyState: ({ title }) => <div>Custom empty: {title}</div>,
            UserMessage: ({ text }) => <div>Custom user: {text}</div>,
            AssistantMessage: ({ children }) => (
              <section aria-label="Custom assistant">{children}</section>
            ),
            Activity: ({ label }) => <div>Custom activity: {label}</div>,
            DashboardChange: ({ change }) => <div>Custom dashboard: {change.title}</div>,
          }}
        />
      </EmbedProvider>,
    );

    expect(await screen.findByText("Custom empty: Ask about your data")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Custom ask" }));
    expect(await screen.findByText("Custom activity: Checking orders")).toBeTruthy();
    finish();
    expect(await screen.findByText("Custom user: Custom question")).toBeTruthy();
    expect(await screen.findByText("Orders are up.")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Custom assistant" })).toBeTruthy();
    expect(await screen.findByText("Custom dashboard: Orders")).toBeTruthy();
    expect(screen.queryByText("Updated the dashboard")).toBeNull();
  });

  it("sends the page's filters with each message", async () => {
    const client = fakeClient([{ type: "done" }]);
    const region = {
      kind: "comparison",
      operator: "eq",
      left: { kind: "reference", name: "region" },
      right: { kind: "literal", value: "EMEA" },
    } as const;
    Object.assign(client, {
      createThread: vi.fn(async () => ({ id: "t1", title: "New", lastActivityAt: "" })),
    });
    render(
      <EmbedProvider client={client} pageFilters={[region]}>
        <EmbedChat threadId={null} />
      </EmbedProvider>,
    );
    await userEvent.type(screen.getByRole("textbox"), "Hi{Enter}");
    await waitFor(() =>
      expect(client.sendMessage).toHaveBeenCalledWith("t1", "Hi", expect.any(AbortSignal), {
        pageFilters: [region],
      }),
    );
  });

  it("reports a usage limit to the host, says when it's back and holds the composer", async () => {
    const client = fakeClient();
    const { EmbedRequestError } = await import("./protocol");
    client.sendMessage.mockImplementation(async function* () {
      throw new EmbedRequestError(
        429,
        "HQ_CLOUD_EMBED_USAGE_LIMIT",
        "Your organisation has reached today's message limit. Try again tomorrow.",
        { limit: "tenant-messages", retryAfterSeconds: 5 * 3_600 },
      );
    });
    const events: HostEvent[] = [];
    render(
      <EmbedProvider client={client} onEvent={(event) => events.push(event)}>
        <EmbedChat threadId="t1" />
      </EmbedProvider>,
    );
    // The composer opens once the thread has loaded.
    await waitFor(() => expect(screen.getByRole("textbox").hasAttribute("disabled")).toBe(false));
    await userEvent.type(screen.getByRole("textbox"), "How many?{Enter}");
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Your team has used today's questions. They're back at",
    );
    expect(events).toEqual([
      {
        type: "usageLimit",
        message: "Your organisation has reached today's message limit. Try again tomorrow.",
        limit: "tenant-messages",
        retryAfterSeconds: 5 * 3_600,
      },
    ]);
    await waitFor(() => expect(screen.getByRole("textbox").hasAttribute("disabled")).toBe(true));
    expect(screen.getByText(/in 5 hours/, { selector: "[role=status]" })).toBeTruthy();
  });

  it("shows the server's message at a monthly token cap, not a daily one", async () => {
    const client = fakeClient();
    const { EmbedRequestError } = await import("./protocol");
    client.sendMessage.mockImplementation(async function* () {
      throw new EmbedRequestError(
        429,
        "HQ_CLOUD_EMBED_USAGE_LIMIT",
        "Your organisation has reached this month's assistant limit.",
        { limit: "tenant-tokens", retryAfterSeconds: 12 * 86_400 },
      );
    });
    render(
      <EmbedProvider client={client}>
        <EmbedChat threadId="t1" />
      </EmbedProvider>,
    );
    await waitFor(() => expect(screen.getByRole("textbox").hasAttribute("disabled")).toBe(false));
    await userEvent.type(screen.getByRole("textbox"), "How many?{Enter}");
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Your organisation has reached this month's assistant limit.",
    );
    expect(screen.queryByText(/today's questions/)).toBeNull();
    await waitFor(() => expect(screen.getByRole("textbox").hasAttribute("disabled")).toBe(true));
  });

  it("shows how many questions are left when few are", async () => {
    const client = fakeClient([{ type: "text", delta: "Hi." }, { type: "done" }]);
    // Plenty at first; three left once the turn has spent one.
    const usage = (remaining: number) => ({
      used: 50 - remaining,
      limit: 50,
      remaining,
      resetsAt: new Date(Date.now() + 3_600_000).toISOString(),
      tenantExhausted: false,
    });
    (client as unknown as { getUsage: unknown }).getUsage = vi
      .fn()
      .mockResolvedValueOnce(usage(20))
      .mockResolvedValue(usage(3));
    render(
      <EmbedProvider client={client}>
        <EmbedChat threadId="t1" />
      </EmbedProvider>,
    );
    await waitFor(() => expect(screen.getByRole("textbox").hasAttribute("disabled")).toBe(false));
    expect(screen.queryByText(/left today/)).toBeNull();
    await userEvent.type(screen.getByRole("textbox"), "Hello{Enter}");
    expect(await screen.findByText("3 questions left today")).toBeTruthy();
  });

  it("switches an answer to a table and shows how it's calculated", async () => {
    const client = fakeClient();
    render(
      <EmbedProvider client={client}>
        <AnswerCard answer={answer} />
      </EmbedProvider>,
    );
    await userEvent.click(await screen.findByRole("button", { name: "More actions" }));
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "Table" }));
    expect(await screen.findByRole("table")).toBeTruthy();
    expect(screen.getByRole("cell", { name: "DHL" })).toBeTruthy();
    // The table came from the server's tile run, not the card's own query.
    expect(
      (client as unknown as { runDraftTile: ReturnType<typeof vi.fn> }).runDraftTile,
    ).toHaveBeenCalled();
    await userEvent.click(screen.getByText("How it's calculated"));
    expect(screen.getByText("Measures: shipments")).toBeTruthy();
    expect(screen.getByText("By: carrier")).toBeTruthy();
  });

  it("reports a problem with an answer to the team in the person's words", async () => {
    const client = fakeClient();
    const reportAnswer = vi.fn(async () => undefined);
    Object.assign(client, { reportAnswer });
    render(
      <EmbedProvider client={client}>
        <AnswerCard answer={answer} />
      </EmbedProvider>,
    );
    // Only Report a problem: no thumbs, no Explain, and How it's calculated stays.
    expect(await screen.findByText("How it's calculated")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Looks right" })).toBeNull();
    expect(screen.queryByText("Explain")).toBeNull();
    await userEvent.click(await screen.findByRole("button", { name: "More actions" }));
    await userEvent.click(await screen.findByText("Report a problem"));
    expect(
      screen.getByText("Your question and this answer will be sent to the team."),
    ).toBeTruthy();
    await userEvent.type(screen.getByLabelText("What looks wrong?"), "UPS looks low");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Sent to the team. Thanks for telling us.")).toBeTruthy();
    expect(reportAnswer).toHaveBeenCalledWith(answer.answerId, "UPS looks low");
  });

  it("hides the query when the permission set says so, and uses a host chart in the slot", async () => {
    const client = fakeClient();
    const HostChart = vi.fn(() => <div>host chart</div>);
    render(
      <EmbedProvider client={client} showQuery={false}>
        <AnswerCard answer={answer} Chart={HostChart} />
      </EmbedProvider>,
    );
    expect(await screen.findByText("host chart")).toBeTruthy();
    expect(screen.queryByText("How it's calculated")).toBeNull();
  });

  it("applies theme tokens as variables on the root", () => {
    const { container } = render(
      <EmbedProvider
        client={fakeClient()}
        theme={{ colorScheme: "dark", colors: { accent: "#ff0066" }, radius: { md: "2px" } }}
      >
        <span />
      </EmbedProvider>,
    );
    const root = container.querySelector(".hq-embed") as HTMLElement;
    expect(root.dataset.scheme).toBe("dark");
    expect(root.style.getPropertyValue("--hq-color-accent")).toBe("#ff0066");
    expect(root.style.getPropertyValue("--hq-radius-md")).toBe("2px");
  });

  it("describes filters in business words, never SQL", () => {
    expect(
      describeQuery({
        measures: ["onTimeRate"],
        by: "week",
        filters: [
          {
            kind: "comparison",
            operator: "eq",
            left: { kind: "reference", name: "region" },
            right: { kind: "literal", value: "EMEA" },
          },
        ],
      }),
    ).toEqual(["Measures: onTimeRate", "By: week", "Only where region is “EMEA”"]);
  });
});
