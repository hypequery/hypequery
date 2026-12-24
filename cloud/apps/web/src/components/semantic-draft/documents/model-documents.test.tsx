// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DataModelTable } from "@/components/datasets/data-model-table";
import { orders } from "@/components/datasets/model-table.fixtures";
import {
  ModelDocuments,
  DraftModelDocuments,
  PROFILE_POLL_MS,
  PublishedModelDocuments,
} from "./model-documents";
import type { DraftWorkingCopy } from "../use-draft-working-copy";
import { TELL_ASSISTANT_EVENT } from "@/lib/semantic-draft/client/chat-events";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
describe("model documents", () => {
  it("shows the one document the sidebar opened, with no tabs of its own", () => {
    const view = (document?: "business" | "glossary") => (
      <ModelDocuments datasets={[orders]} profile={{ summary: "A shop" }} document={document} />
    );
    const { rerender } = render(view());
    expect(screen.getByRole("heading", { name: "Business context" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Glossary" })).toBeNull();
    expect(screen.queryByRole("tab")).toBeNull();
    rerender(view("glossary"));
    expect(screen.getByRole("heading", { name: "Glossary" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Business context" })).toBeNull();
  });

  it("shows a document skeleton until the business context arrives", async () => {
    let resolve!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((done) => {
            resolve = done;
          }),
      ),
    );
    render(<PublishedModelDocuments datasets={[orders]} />);
    expect(
      screen.getByRole("status", { name: "Loading documents" }).getAttribute("aria-busy"),
    ).toBe("true");
    expect(screen.queryByText(/No business context recorded/)).toBeNull();
    resolve(new Response(JSON.stringify({ profile: { summary: "A shop" } })));
    expect(await screen.findByText("A shop")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("says Production is read-only and offers a draft to members who can make one", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ profile: { summary: "A shop" } }))),
    );
    const onEdit = vi.fn();
    const view = render(<PublishedModelDocuments datasets={[orders]} onEdit={onEdit} />);
    expect(await screen.findByText("Read-only on Production.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Create a draft to edit" }));
    expect(onEdit).toHaveBeenCalledOnce();
    view.unmount();
    // Without the right to make drafts, it only says so.
    render(<PublishedModelDocuments datasets={[orders]} />);
    expect(await screen.findByText("Read-only on Production.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Create a draft to edit" })).toBeNull();
  });

  it("retries a failed document request without reopening the view", async () => {
    const user = userEvent.setup();
    const fetch = vi
      .fn()
      .mockRejectedValueOnce(new Error("Offline"))
      .mockResolvedValueOnce(new Response(JSON.stringify({ profile: {} })));
    vi.stubGlobal("fetch", fetch);
    render(<PublishedModelDocuments datasets={[]} />);
    expect((await screen.findByRole("alert")).textContent).toContain("Couldn't reach hypequery.");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect((await screen.findAllByText("Not recorded yet.")).length).toBeGreaterThan(0);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[0]![1].signal.aborted).toBe(true);
  });

  it("keeps loaded documents visible when a background refresh fails", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ profile: { summary: "A shop" } })))
      .mockRejectedValue(new Error("Offline"));
    vi.stubGlobal("fetch", fetch);
    render(<PublishedModelDocuments datasets={[orders]} />);
    expect(await screen.findByText("A shop")).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(PROFILE_POLL_MS));
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(screen.getByText("A shop")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("shows documents before the first dataset exists and follows stored profile changes", () => {
    const content = (summary: string) => (
      <DataModelTable
        datasets={[]}
        versionLabel="Draft"
        codeManaged={false}
        views={[{ view: "diagram" }, { view: "documents" }]}
        viewContent={<ModelDocuments datasets={[]} profile={{ summary }} />}
      />
    );
    const { rerender } = render(content("First profile"));
    // With no dataset to open, the model opens on its documents, their section expanded.
    expect(screen.getByRole("button", { name: "Documents" }).getAttribute("aria-expanded")).toBe(
      "true",
    );
    expect(
      screen.getByRole("button", { name: "Business context" }).getAttribute("aria-current"),
    ).toBe("true");
    expect(screen.getByText("First profile")).toBeTruthy();
    rerender(content("Updated profile"));
    expect(screen.getByText("Updated profile")).toBeTruthy();
    expect(screen.queryByText("First profile")).toBeNull();
  });
  it("shows only business context and the glossary, read-only once published", () => {
    const profile = {
      summary: "A shop",
      kpis: [{ name: "Activation", definition: "First purchase" }],
      glossary: [
        { term: "Revenue", meaning: "Net paid value" },
        { term: "Churn", meaning: "Cancelled" },
      ],
    };
    const { rerender } = render(<ModelDocuments datasets={[orders]} profile={profile} />);
    expect(screen.getByText("A shop")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    rerender(<ModelDocuments datasets={[orders]} profile={profile} document="glossary" />);
    expect(screen.queryByRole("textbox")).toBeNull();
    // Revenue's two definitions are listed, with no actions on a published version.
    expect(screen.getAllByText("Net paid value")).toHaveLength(2);
    expect(screen.getByText("Total paid order value.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Use this wording" })).toBeNull();
    expect(screen.getByText("Not linked to a field")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Link to a field in chat" })).toBeNull();
    // Only the team's own terms; model fields are not listed one by one.
    expect(screen.queryByText("Activation")).toBeNull();
  });

  it("saves a field when you leave it, and keeps it after a failed save", async () => {
    const user = userEvent.setup();
    const save = vi
      .fn()
      .mockResolvedValueOnce("Reload this draft before editing.")
      .mockResolvedValueOnce(null);
    render(
      <ModelDocuments
        datasets={[]}
        profile={{ summary: "Before", kpis: [{ name: "MRR", definition: "Old" }] }}
        onSaveProfile={save}
      />,
    );
    expect(screen.queryByRole("button", { name: /Edit|Save/ })).toBeNull();
    const summary = screen.getByRole("textbox", { name: "Summary" });
    await user.clear(summary);
    await user.type(summary, "After");
    await user.tab();
    // The text stays, with a retry beside the reason.
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Reload this draft before editing.",
    );
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(summary).toHaveProperty("value", "After");
    await user.clear(screen.getByRole("textbox", { name: "KPI 1 definition" }));
    await user.type(screen.getByRole("textbox", { name: "KPI 1 definition" }), "Recurring revenue");
    await user.tab();
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Saved"));
    expect(save).toHaveBeenLastCalledWith({
      summary: "After",
      kpis: [{ name: "MRR", definition: "Recurring revenue" }],
    });
  });

  it("keeps the text and can save again after a save that throws", async () => {
    const user = userEvent.setup();
    const save = vi.fn().mockRejectedValueOnce(new Error("Offline")).mockResolvedValue(null);
    render(<ModelDocuments datasets={[]} profile={{ summary: "Before" }} onSaveProfile={save} />);
    await user.type(screen.getByRole("textbox", { name: "Summary" }), " and after");
    await user.tab();
    expect((await screen.findByRole("alert")).textContent).toContain("Offline");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Saved"));
    expect(save).toHaveBeenLastCalledWith({ summary: "Before and after" });
  });

  it("doesn't save a field that didn't change", async () => {
    const user = userEvent.setup();
    const save = vi.fn().mockResolvedValue(null);
    render(<ModelDocuments datasets={[]} profile={{ summary: "Same" }} onSaveProfile={save} />);
    await user.click(screen.getByRole("textbox", { name: "Summary" }));
    await user.tab();
    expect(save).not.toHaveBeenCalled();
  });

  it("asks for a name instead of sending a KPI definition the server would reject", async () => {
    const user = userEvent.setup();
    const save = vi.fn().mockResolvedValue(null);
    render(<ModelDocuments datasets={[]} profile={{}} onSaveProfile={save} />);
    await user.click(screen.getByRole("button", { name: "Add KPI" }));
    await user.click(screen.getByRole("textbox", { name: "KPI 1 definition" }));
    await user.type(screen.getByRole("textbox", { name: "KPI 1 definition" }), "Paid invoices");
    await user.tab();
    expect(await screen.findByText("Give it a name to save it.")).toBeTruthy();
    expect(save).not.toHaveBeenCalled();
  });

  it("warns before leaving while text is typed or saving, and not once it saved", async () => {
    const user = userEvent.setup();
    let finish!: (error: string | null) => void;
    const save = vi.fn(
      () =>
        new Promise<string | null>((resolve) => {
          finish = resolve;
        }),
    );
    render(<ModelDocuments datasets={[]} profile={{ summary: "A shop" }} onSaveProfile={save} />);
    const unload = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(unload()).toBe(false);
    await user.type(screen.getByRole("textbox", { name: "Summary" }), " for dogs");
    expect(unload()).toBe(true);
    await user.tab();
    expect(save).toHaveBeenCalledOnce();
    expect(unload()).toBe(true);
    await act(async () => finish(null));
    expect(unload()).toBe(false);
  });

  it("edits glossary terms in place and removes them", async () => {
    const user = userEvent.setup();
    const save = vi.fn().mockResolvedValue(null);
    render(
      <ModelDocuments
        datasets={[]}
        profile={{ glossary: [{ term: "Churn", meaning: "Cancelled" }] }}
        onSaveProfile={save}
        document="glossary"
      />,
    );
    await user.type(screen.getByRole("textbox", { name: "term 1 definition" }), " this month");
    await user.tab();
    await waitFor(() =>
      expect(save).toHaveBeenLastCalledWith({
        glossary: [{ term: "Churn", meaning: "Cancelled this month" }],
      }),
    );
    await user.click(screen.getByRole("button", { name: "Remove term 1" }));
    await waitFor(() => expect(save).toHaveBeenLastCalledWith({ glossary: [] }));
  });

  it("settles a term defined two ways: take the model's wording, or change the field in chat", async () => {
    const user = userEvent.setup();
    const save = vi.fn().mockResolvedValue(null);
    const told: { message: string; displayText?: string }[] = [];
    const listen = (event: Event) => told.push((event as CustomEvent).detail);
    window.addEventListener(TELL_ASSISTANT_EVENT, listen);
    render(
      <ModelDocuments
        datasets={[orders]}
        profile={{ glossary: [{ term: "Revenue", meaning: "Net paid value" }] }}
        onSaveProfile={save}
        document="glossary"
      />,
    );
    expect(screen.getByText("Needs a decision")).toBeTruthy();
    expect(screen.getByText("This glossary")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Update orders.revenue in chat" }));
    expect(told).toHaveLength(1);
    expect(told[0]!.message).toContain("The glossary defines it as: Net paid value");
    expect(told[0]!.message).toContain("Total paid order value.");
    expect(told[0]!.displayText).toBe(`Make orders.revenue match the glossary's "Revenue".`);
    await user.click(screen.getByRole("button", { name: "Use this wording" }));
    await waitFor(() =>
      expect(save).toHaveBeenLastCalledWith({
        glossary: [{ term: "Revenue", meaning: "Total paid order value." }],
      }),
    );
    window.removeEventListener(TELL_ASSISTANT_EVENT, listen);
  });

  it("asks chat to link a term no field implements, and to add a measure for a KPI", async () => {
    const user = userEvent.setup();
    const told: string[] = [];
    const listen = (event: Event) => told.push((event as CustomEvent).detail.message);
    window.addEventListener(TELL_ASSISTANT_EVENT, listen);
    render(
      <ModelDocuments
        datasets={[orders]}
        profile={{
          kpis: [{ name: "Activation", definition: "First purchase" }],
          glossary: [
            { term: "Revenue trips", meaning: "Trips counted in money measures" },
            { term: "Activation", meaning: "First purchase" },
          ],
        }}
        onSaveProfile={vi.fn().mockResolvedValue(null)}
        document="glossary"
      />,
    );
    expect(screen.getByText("Not linked to a field")).toBeTruthy();
    expect(screen.getByText("No measure yet")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Link to a field in chat" }));
    await user.click(screen.getByRole("button", { name: "Add a measure in chat" }));
    expect(told[0]).toContain(`About the glossary term "Revenue trips"`);
    expect(told[0]).toContain("synonyms");
    expect(told[1]).toContain(`About the KPI "Activation"`);
    window.removeEventListener(TELL_ASSISTANT_EVENT, listen);
  });

  it("saves on the latest revision without undoing what chat changed meanwhile", async () => {
    const user = userEvent.setup();
    const fetch = vi.fn().mockResolvedValue(Response.json({ revision: 10 }));
    vi.stubGlobal("fetch", fetch);
    const model = {
      state: {
        draft: { datasets: [] },
        businessProfile: { summary: "Old", industry: "Retail" },
        deploymentDraftId: "draft-id",
        revision: 1,
      },
      readOnly: false,
      reload: vi.fn(),
    } as unknown as DraftWorkingCopy;
    const { rerender } = render(<DraftModelDocuments model={model} />);
    const summary = screen.getByRole("textbox", { name: "Summary" });
    await user.clear(summary);
    await user.type(summary, "Mine");
    rerender(
      <DraftModelDocuments
        model={{
          ...model,
          state: {
            ...model.state!,
            revision: 9,
            businessProfile: { summary: "Old", industry: "Changed in chat" },
          },
        }}
      />,
    );
    expect(summary).toHaveProperty("value", "Mine");
    await user.tab();
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(JSON.parse(fetch.mock.calls[0]![1].body)).toEqual({
      revision: 9,
      profile: { summary: "Mine", industry: "Changed in chat" },
    });
    expect(model.reload).toHaveBeenCalled();
  });

  it("builds a queued save on the one before it, before the reload renders", async () => {
    const user = userEvent.setup();
    let finishFirst!: () => void;
    const fetch = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            finishFirst = () => resolve(Response.json({ revision: 2 }));
          }),
      )
      .mockResolvedValueOnce(Response.json({ revision: 3 }));
    vi.stubGlobal("fetch", fetch);
    const model = {
      state: {
        draft: { datasets: [] },
        businessProfile: { summary: "Old" },
        deploymentDraftId: "draft-id",
        revision: 1,
      },
      readOnly: false,
      // The reload never re-renders here: the queued save must not need it.
      reload: vi.fn(),
    } as unknown as DraftWorkingCopy;
    render(<DraftModelDocuments model={model} />);
    await user.clear(screen.getByRole("textbox", { name: "Summary" }));
    await user.type(screen.getByRole("textbox", { name: "Summary" }), "First");
    await user.type(screen.getByRole("textbox", { name: "Industry" }), "Retail");
    await user.tab();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    act(() => finishFirst());
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(JSON.parse(fetch.mock.calls[1]![1].body)).toEqual({
      revision: 2,
      profile: { summary: "First", industry: "Retail" },
    });
  });

  it("saves on leaving the field, not mid-typing, and Escape puts back the saved text", async () => {
    const user = userEvent.setup();
    const save = vi.fn().mockResolvedValue(null);
    render(<ModelDocuments datasets={[]} profile={{ summary: "Shoes" }} onSaveProfile={save} />);
    const summary = screen.getByRole("textbox", { name: "Summary" });
    await user.type(summary, " and socks");
    // A pause in typing saves nothing: each save reloads the draft under the cursor.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(save).not.toHaveBeenCalled();
    await user.tab();
    await waitFor(() => expect(save).toHaveBeenCalledWith({ summary: "Shoes and socks" }));
    await user.type(screen.getByRole("textbox", { name: "Industry" }), "Retail");
    await user.keyboard("{Escape}");
    expect(screen.getByRole("textbox", { name: "Industry" })).toHaveProperty("value", "");
    expect(save).toHaveBeenCalledTimes(1);
    // The next edit saves as usual.
    await user.type(screen.getByRole("textbox", { name: "Industry" }), "Footwear");
    await user.tab();
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(save.mock.calls[1]![0]).toMatchObject({ industry: "Footwear" });
  });

  it("writes goals and caveats as bullets, and conventions in place", async () => {
    const user = userEvent.setup();
    const save = vi.fn().mockResolvedValue(null);
    render(<ModelDocuments datasets={[]} profile={{}} onSaveProfile={save} />);
    await user.type(screen.getByRole("textbox", { name: "Goals 1" }), "Grow MRR{Enter}");
    await user.type(screen.getByRole("textbox", { name: "Goals 2" }), "Cut churn");
    await user.tab();
    await waitFor(() =>
      expect(save).toHaveBeenLastCalledWith({ goals: ["Grow MRR", "Cut churn"] }),
    );
    await user.type(
      screen.getByRole("textbox", { name: "Conventions" }),
      "Fiscal year starts in April",
    );
    await user.tab();
    await waitFor(() =>
      expect(save).toHaveBeenLastCalledWith({
        goals: ["Grow MRR", "Cut churn"],
        conventions: "Fiscal year starts in April",
      }),
    );
    // No "Suggest a change": every section is written here.
    expect(screen.queryByRole("button", { name: /Suggest/ })).toBeNull();
  });

  it("edits a term found by search without dropping the others", async () => {
    const user = userEvent.setup();
    const save = vi.fn().mockResolvedValue(null);
    const glossary = Array.from({ length: 7 }, (_, i) => ({
      term: `Term ${i + 1}`,
      meaning: `Meaning ${i + 1}`,
    }));
    render(
      <ModelDocuments
        datasets={[]}
        profile={{ glossary }}
        onSaveProfile={save}
        document="glossary"
      />,
    );
    await user.type(screen.getByRole("searchbox", { name: "Search the glossary" }), "Meaning 7");
    expect(screen.queryByText("Meaning 1")).toBeNull();
    const meaning = screen.getByRole("textbox", { name: "term 7 definition" });
    await user.clear(meaning);
    await user.type(meaning, "Updated");
    await user.tab();
    await waitFor(() => expect(save).toHaveBeenCalled());
    const saved = save.mock.calls.at(-1)![0].glossary;
    expect(saved).toHaveLength(7);
    expect(saved[6]).toEqual({ term: "Term 7", meaning: "Updated" });
  });
});
