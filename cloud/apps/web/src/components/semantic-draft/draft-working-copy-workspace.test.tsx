// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { openDocument } from "@/lib/semantic-draft/client/chat-events";
import userEvent from "@testing-library/user-event";

const fixtures = vi.hoisted(() => ({
  loaded: true,
  staging: { kind: "idle" } as { kind: string },
  model: {
    state: {
      liveContract: null,
      deploymentDraftId: "draft-one",
      revision: 1,
      name: "First model",
      assistantUnavailable: null as string | null,
      schema: { tables: [{ name: "orders" }] },
      draft: { datasets: [] as { name: string; measures: unknown[] }[] },
    },
    busy: false,
  },
}));
const page = vi.hoisted(() => ({ pathname: "/chat" }));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  usePathname: () => page.pathname,
}));
vi.mock("@/components/onboarding/funnel-tracker", () => ({ useOnboardingStep: () => {} }));
// The setup conversation has its own tests; here it only needs to be placed.
vi.mock("@/components/semantic-draft/setup/setup-conversation", async (original) => ({
  ...(await original<typeof import("@/components/semantic-draft/setup/setup-conversation")>()),
  useSetupConversation: (_model: unknown, _chat: unknown, enabled: boolean) =>
    enabled
      ? {
          intro: <p>Which tables do you want to report on?</p>,
          placeholder: "",
          ready: false,
          loading: false,
        }
      : null,
}));
vi.mock("./use-draft-working-copy", () => ({
  useDraftWorkingCopy: () =>
    fixtures.loaded ? fixtures.model : { ...fixtures.model, state: null },
}));
vi.mock("./chat/use-draft-chat", () => ({ useDraftChat: () => ({ loading: false, entries: [] }) }));
vi.mock("./checks/use-auto-staging", () => ({ useAutoStaging: () => fixtures.staging }));
vi.mock("@/components/assistant/approval-mode", () => ({
  useApprovalMode: () => ["manual", () => {}],
}));
vi.mock("./chat/chat-handoff", () => ({ takeChatHandoff: () => null }));
vi.mock("@/components/semantic-draft/setup/not-included", () => ({
  NotIncluded: () => <p>What the model leaves out</p>,
}));
vi.mock("@/components/semantic-draft/setup/setup-step", () => ({ SetupStep: () => null }));
vi.mock("./chat/draft-chat-header", () => ({
  DraftChatHeader: ({ viewActions }: { viewActions?: import("react").ReactNode }) => (
    <header>{viewActions}</header>
  ),
}));
vi.mock("./chat/draft-chat", () => ({
  DraftChat: ({
    model,
    config,
  }: {
    model: typeof fixtures.model;
    config: {
      intro?: import("react").ReactNode;
      toolbarEnd?: import("react").ReactNode;
      afterEntries?: import("react").ReactNode;
      aboveComposer?: import("react").ReactNode;
      disabled?: boolean;
    };
  }) => (
    <div>
      {config.intro}
      {config.toolbarEnd}
      <section aria-label="Below the conversation">{config.afterEntries}</section>
      {config.aboveComposer}
      <input
        disabled={config.disabled}
        aria-label={`Chat in ${model.state.deploymentDraftId}`}
        defaultValue="My business context"
      />
    </div>
  ),
}));
vi.mock("./editor/draft-measure-editor", () => ({
  DraftMeasureEditor: ({
    model,
    viewActions,
    documentRequest,
  }: {
    model: typeof fixtures.model;
    viewActions?: import("react").ReactNode;
    documentRequest?: { document: string } | null;
  }) => (
    <div>
      <header>{viewActions}</header>
      <p>Model in {model.state.deploymentDraftId}</p>
      {documentRequest ? <p>Showing {documentRequest.document}</p> : null}
    </div>
  ),
}));
vi.mock("./documents/model-documents", () => ({
  DraftModelDocuments: ({ model }: { model: typeof fixtures.model }) => (
    <p>Documents in {model.state.deploymentDraftId}</p>
  ),
}));
import { DraftWorkingCopyWorkspace } from "./draft-working-copy-workspace";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
describe("shared first deployment workspace", () => {
  beforeEach(() => {
    page.pathname = "/chat";
    fixtures.loaded = true;
    fixtures.staging = { kind: "idle" };
    fixtures.model.state.draft.datasets = [];
    fixtures.model.state.revision = 1;
    fixtures.model.state.assistantUnavailable = null;
  });
  it("says once that the assistant has no key: above the setup, then above the composer", () => {
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    fixtures.model.state.assistantUnavailable = "It needs a key.";
    const workspace = () => (
      <DraftWorkingCopyWorkspace draftId="draft-one" onDraftCreated={() => {}} showModelEditor />
    );
    const { rerender } = render(workspace());
    expect(screen.getAllByLabelText("Assistant unavailable")).toHaveLength(1);
    fixtures.model.state.draft.datasets = [{ name: "orders", measures: [] }];
    rerender(workspace());
    expect(screen.getByRole("note", { name: "Assistant unavailable" }).textContent).toContain(
      "It needs a key.",
    );
    expect(screen.getAllByLabelText("Assistant unavailable")).toHaveLength(1);
    expect((screen.getByLabelText("Chat in draft-one") as HTMLInputElement).disabled).toBe(true);
  });
  it("doesn't open the split for a draft that already had datasets when it loaded", () => {
    fixtures.loaded = false;
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    // A new element each time, so every rerender reads the working copy again.
    const workspace = () => (
      <DraftWorkingCopyWorkspace
        draftId="draft-one"
        onDraftLoaded={() => {}}
        onDraftCreated={() => {}}
        showModelEditor
      />
    );
    const { rerender } = render(workspace());
    fixtures.loaded = true;
    fixtures.model.state.draft.datasets = [{ name: "orders", measures: [] }];
    rerender(workspace());
    // Not a first deployment's first dataset: the split stays closed.
    expect(screen.queryByText("Model in draft-one")).toBeNull();
  });
  it("shows the first-deployment steps over a chat skeleton, not a chat turn, while loading", () => {
    fixtures.loaded = false;
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    render(
      <DraftWorkingCopyWorkspace
        draftId={null}
        onDraftLoaded={() => {}}
        onDraftCreated={() => {}}
        showModelEditor
        firstDeployment
      />,
    );
    expect(screen.getByRole("navigation", { name: "First deployment" })).toBeTruthy();
    expect(screen.getByRole("status", { name: "Loading chat" })).toBeTruthy();
    expect(screen.queryByText(/Reading your tables/)).toBeNull();
    // Later steps are progress, not buttons.
    expect(screen.queryByRole("button", { name: /Publish$/ })).toBeNull();
    expect(screen.getByText("Publish")).toBeTruthy();
  });
  it("keeps first-deployment guidance on a draft reached without the page flag", () => {
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    render(
      <DraftWorkingCopyWorkspace
        draftId="draft-one"
        onDraftLoaded={() => {}}
        onDraftCreated={() => {}}
        showModelEditor
      />,
    );
    expect(screen.getByRole("navigation", { name: "First deployment" })).toBeTruthy();
    expect(screen.getByText("Which tables do you want to report on?")).toBeTruthy();
  });
  it("shows a document a chat link asks for beside the chat", () => {
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    render(
      <DraftWorkingCopyWorkspace
        draftId="draft-one"
        onDraftLoaded={() => {}}
        onDraftCreated={() => {}}
        showModelEditor
        firstDeployment
      />,
    );
    expect(screen.queryByText("Model in draft-one")).toBeNull();
    act(() => openDocument("glossary"));
    expect(screen.getByText("Model in draft-one")).toBeTruthy();
    expect(screen.getByText("Showing glossary")).toBeTruthy();
    expect(screen.getByLabelText("Chat in draft-one")).toBeTruthy();
  });
  it("blocks review and publishing until a dataset exists without an extra view bar", async () => {
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const user = userEvent.setup();
    render(
      <DraftWorkingCopyWorkspace
        draftId="draft-one"
        onDraftLoaded={() => {}}
        onDraftCreated={() => {}}
        showModelEditor
        firstDeployment
      />,
    );
    expect(screen.queryByRole("group", { name: "Draft workspace view" })).toBeNull();
    expect(screen.getByRole("link", { name: /Add your data/ }).getAttribute("href")).toBe(
      "/onboarding/clickhouse",
    );
    // Only Add your data is clickable; the rest show where setup is.
    for (const step of [/Describe your data/, /Review draft/, /Publish$/]) {
      expect(screen.queryByRole("button", { name: step })).toBeNull();
      expect(screen.queryByRole("link", { name: step })).toBeNull();
    }
    await user.click(screen.getByRole("button", { name: "Split view" }));
    expect(screen.getByText("Model in draft-one")).toBeTruthy();
    expect(screen.getByLabelText("Chat in draft-one")).toBeTruthy();
    const closeSplit = screen.getByRole("button", { name: "Close split view" });
    expect(closeSplit.closest('nav[aria-label="First deployment"]')).not.toBeNull();
    await user.click(closeSplit);
    expect(screen.queryByText("Model in draft-one")).toBeNull();
    expect(
      screen
        .getByRole("button", { name: "Split view" })
        .closest('nav[aria-label="First deployment"]'),
    ).not.toBeNull();
  });
  it("pins a dismissable banner above the chat once the model is ready", async () => {
    window.localStorage.clear();
    fixtures.model.state.draft.datasets = [{ name: "orders", measures: [] }];
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const user = userEvent.setup();
    render(
      <DraftWorkingCopyWorkspace
        draftId="draft-one"
        onDraftLoaded={() => {}}
        onDraftCreated={() => {}}
        showModelEditor
        firstDeployment
      />,
    );
    expect(screen.queryByRole("region", { name: "Ready to publish" })).toBeNull();
    fixtures.staging = { kind: "ready" };
    cleanup();
    render(
      <DraftWorkingCopyWorkspace
        draftId="draft-one"
        onDraftLoaded={() => {}}
        onDraftCreated={() => {}}
        showModelEditor
        firstDeployment
      />,
    );
    // Pinned above the chat once ready, and dismissed for good.
    const banner = screen.getByRole("region", { name: "Ready to publish" });
    expect(screen.getByRole("link", { name: "Review & publish" }).getAttribute("href")).toBe(
      "/datasets/review?draft=draft-one&from=chat",
    );
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(banner.isConnected).toBe(false);
    expect(window.localStorage.getItem("hq:ready-banner-dismissed:draft-one")).toBe("1");
    fixtures.staging = { kind: "idle" };
  });

  it("leaves the not-included note to the setup analysis, not pinned below the chat", () => {
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    fixtures.model.state.draft.datasets = [{ name: "orders", measures: [] }];
    render(
      <DraftWorkingCopyWorkspace
        draftId="draft-one"
        onDraftLoaded={() => {}}
        onDraftCreated={() => {}}
        showModelEditor
        firstDeployment
      />,
    );
    const below = screen.getByRole("region", { name: "Below the conversation" });
    expect(below.textContent).not.toContain("What the model leaves out");
  });

  it("reaches the chat from the Data Model on a phone, and goes back", async () => {
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    page.pathname = "/datasets";
    const user = userEvent.setup();
    render(
      <DraftWorkingCopyWorkspace
        draftId="draft-one"
        onDraftLoaded={() => {}}
        onDraftCreated={() => {}}
        showModelEditor
        initialView="model"
      />,
    );
    const edit = screen.getByRole("button", { name: "Edit with chat" });
    expect(edit.className).not.toContain("hidden");
    expect(screen.queryByLabelText("Chat in draft-one")).toBeNull();
    await user.click(edit);
    expect(screen.getByLabelText("Chat in draft-one")).toBeTruthy();
    expect(screen.queryByText("Model in draft-one")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Close chat" }));
    expect(screen.getByText("Model in draft-one")).toBeTruthy();
  });
});
