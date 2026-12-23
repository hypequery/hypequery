// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CustomerContextPage } from "./customer-context-page";

const acme = {
  id: "11111111-1111-4111-8111-111111111111",
  tenantKey: "acme",
  displayName: "Acme Corp",
  enabled: true,
};
const globex = {
  id: "22222222-2222-4222-8222-222222222222",
  tenantKey: "globex",
  displayName: "Globex",
  enabled: true,
};

type Handler = (init?: RequestInit) => [number, unknown];

function api(routes: Record<string, Handler>) {
  return vi.fn(async (url: string, init?: RequestInit) => {
    const route = `${init?.method ?? "GET"} ${url}`;
    const handler = routes[route];
    if (!handler) throw new Error(`unexpected ${route}`);
    const [status, body] = handler(init);
    return new Response(JSON.stringify(body), { status });
  });
}

const reads: Record<string, Handler> = {
  "GET /api/embed/tenants": () => [200, { tenants: [acme, globex] }],
  "GET /api/embed/context": () => [
    200,
    { note: "Weeks start on Monday.", tenantsWithNotes: [acme.id] },
  ],
  [`GET /api/embed/tenants/${acme.id}/context`]: () => [200, { note: "They report in EUR." }],
  [`GET /api/embed/tenants/${globex.id}/context`]: () => [200, { note: null }],
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

describe("Settings › Customer access › Context", () => {
  it("lists all customers first, then customers with a dot for those with a note", async () => {
    vi.stubGlobal("fetch", api(reads));
    render(<CustomerContextPage canManage initialCustomer={null} />);

    const nav = await screen.findByRole("navigation", { name: "Layers" });
    const buttons = within(nav).getAllByRole("button");
    expect(buttons.map((button) => button.textContent)).toEqual([
      expect.stringContaining("All customers"),
      expect.stringContaining("Acme Corp"),
      expect.stringContaining("Globex"),
    ]);
    expect(within(buttons[1]!).queryByLabelText("Has a note")).not.toBeNull();
    expect(within(buttons[2]!).queryByLabelText("Has a note")).toBeNull();
  });

  it("edits the all-customers note, counting against the cap, with no test panel", async () => {
    vi.stubGlobal("fetch", api(reads));
    render(<CustomerContextPage canManage initialCustomer={null} />);

    const editor = await screen.findByLabelText("Note for all customers");
    fireEvent.change(editor, { target: { value: "Revenue is net of refunds." } });
    expect(screen.getAllByText("Unsaved").length).toBe(2);
    expect(screen.getByLabelText("Characters").textContent).toBe("26 / 2,048");
    // A notes editor: no preview of the prompt, no trial turn.
    expect(screen.queryByText("What the model receives")).toBeNull();
    expect(screen.queryByRole("button", { name: "Ask as this customer" })).toBeNull();
  });

  it("says a customer with no note inherits the all-customers note", async () => {
    vi.stubGlobal("fetch", api(reads));
    render(<CustomerContextPage canManage initialCustomer={globex.id} />);

    await screen.findByLabelText("Note for Globex");
    expect(screen.getByRole("note").textContent).toBe("Inherits the all-customers note");
  });

  it("saves with ⌘S and on blur, and inserts a starter with one click", async () => {
    const saved: unknown[] = [];
    const fetch = api({
      ...reads,
      [`PUT /api/embed/tenants/${globex.id}/context`]: (init) => {
        const body = JSON.parse(String(init?.body)) as { note: string };
        saved.push(body.note);
        return [200, { note: body.note.trim() || null }];
      },
    });
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    render(<CustomerContextPage canManage initialCustomer={globex.id} />);

    const editor = await screen.findByLabelText("Note for Globex");
    await user.click(screen.getByRole("button", { name: "Currency" }));
    expect((editor as HTMLTextAreaElement).value).toBe("They report in EUR.");
    fireEvent.keyDown(editor, { key: "s", metaKey: true });
    await waitFor(() => expect(saved).toEqual(["They report in EUR."]));
    await waitFor(() => expect(screen.getByText("Saved")).toBeTruthy());
    // The new note gets its dot.
    const globexRow = screen.getAllByRole("button").find((b) => b.textContent?.includes("Globex"))!;
    await waitFor(() => expect(within(globexRow).queryByLabelText("Has a note")).not.toBeNull());

    fireEvent.change(editor, { target: { value: "They report in GBP." } });
    fireEvent.blur(editor);
    await waitFor(() => expect(saved).toEqual(["They report in EUR.", "They report in GBP."]));
  });

  it("refuses to save a note over the cap", async () => {
    const fetch = api(reads);
    vi.stubGlobal("fetch", fetch);
    render(<CustomerContextPage canManage initialCustomer={null} />);

    const editor = await screen.findByLabelText("Note for all customers");
    fireEvent.change(editor, { target: { value: "x".repeat(2049) } });
    fireEvent.blur(editor);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByLabelText("Characters").className).toContain("text-destructive");
    expect(fetch.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
  });

  it("is read-only for a Developer: no editing or starters", async () => {
    const fetch = api(reads);
    vi.stubGlobal("fetch", fetch);
    render(<CustomerContextPage canManage={false} initialCustomer={null} />);

    const editor = (await screen.findByLabelText("Note for all customers")) as HTMLTextAreaElement;
    expect(editor.readOnly).toBe(true);
    expect(screen.getByText("Read-only")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Week start" })).toBeNull();
    fireEvent.blur(editor);
    expect(fetch.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
  });

  it("tries a customer's note again after it couldn't be read", async () => {
    let failing = true;
    const note = `GET /api/embed/tenants/${acme.id}/context`;
    vi.stubGlobal(
      "fetch",
      api({
        ...reads,
        [note]: () => (failing ? [503, { error: "Try later." }] : [200, { note: "In EUR." }]),
      }),
    );
    const user = userEvent.setup();
    render(<CustomerContextPage canManage initialCustomer={acme.id} />);

    expect((await screen.findByRole("alert")).textContent).toContain("Try later.");
    // The other notes still open.
    expect(screen.getByRole("navigation", { name: "Layers" })).toBeTruthy();
    failing = false;
    await user.click(screen.getByRole("button", { name: /retry|try again/i }));
    expect(await screen.findByDisplayValue("In EUR.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
