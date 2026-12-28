vi.mock("@/lib/customer-access/shared-datasets-store", () => ({
  readSharedDatasets: async () => null,
}));
vi.mock("@/lib/onboarding/preference-store", () => ({
  readOnboardingPreference: async () => ({ deployment: "ui", startingPoint: "assisted" }),
}));
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, it, expect, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  target: vi.fn(),
  named: vi.fn(),
  own: vi.fn(),
  mode: vi.fn(),
  drafts: vi.fn(),
  version: vi.fn(),
  active: vi.fn(),
  connected: vi.fn(),
  state: vi.fn(),
  open: vi.fn(),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  redirect: (href: string) => {
    throw new Error(`redirect:${href}`);
  },
}));
vi.mock("@/lib/organizations/request-context", () => ({ getOrganizationContext: mocks.context }));
vi.mock("@/lib/projects/provisioning", () => ({ getDefaultDeploymentTarget: mocks.target }));
vi.mock("@/lib/datasets/overview", () => ({ getWorkspaceDraft: mocks.named }));
vi.mock("@/lib/semantic-draft/draft/store", () => ({
  readDraft: mocks.own,
  readManagedBy: mocks.mode,
}));
vi.mock("@/lib/clickhouse/connection-store", () => ({ hasClickHouseConnection: mocks.connected }));
vi.mock("@/lib/semantic-draft/draft-view", () => ({
  loadDraftState: mocks.state,
  openWorkingDraft: mocks.open,
}));
vi.mock("@/lib/deployments/drafts", () => ({ listProjectDrafts: mocks.drafts }));
vi.mock("@/lib/deployments/versions", () => ({ getCurrentPublishedVersion: mocks.version }));
vi.mock("@/lib/assistant/metric-requests", () => ({ listMyMetricRequests: async () => [] }));
vi.mock("@/lib/control-plane/active-contract", () => ({
  readActiveDeploymentContract: mocks.active,
}));
vi.mock("@/components/assistant/published/published-chat", () => ({
  PublishedChat: (props: {
    published: boolean;
    drafts: { id: string }[];
    welcome: { connection?: { mcp: string; canManageKeys: boolean; answers: unknown[] } } | null;
    datasets?: string[];
    modelHidden?: boolean;
    dashboardId?: string | null;
  }) => (
    <div
      data-published={String(props.published)}
      data-dashboard={props.dashboardId ?? ""}
      data-hidden={String(Boolean(props.modelHidden))}
      data-datasets={props.datasets?.join(",")}
      data-drafts={props.drafts.map((draft) => draft.id).join(",")}
      data-welcome={String(Boolean(props.welcome))}
      data-mcp={props.welcome?.connection?.mcp}
      data-keys={String(props.welcome?.connection?.canManageKeys)}
      data-answers={props.welcome?.connection?.answers.length}
    />
  ),
}));
vi.mock("@/components/semantic-draft/semantic-draft-workspace", () => ({
  SemanticDraftWorkspace: (props: {
    initialDraftId?: string;
    initialState?: { deploymentDraftId: string } | null;
    shellSelection: boolean;
    firstDeployment?: boolean;
  }) => (
    <div
      data-state={props.initialState?.deploymentDraftId}
      data-draft={props.initialDraftId}
      data-shell={String(props.shellSelection)}
      data-first={String(Boolean(props.firstDeployment))}
    />
  ),
}));
import Page from "./page";
const render = async (draft?: string, extra: Record<string, string> = {}) =>
  renderToStaticMarkup(
    await Page({
      searchParams: Promise.resolve(draft === undefined ? extra : { draft, ...extra }),
    }),
  );
describe("draft editor selection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.context.mockResolvedValue({
      organization: { id: "org", slug: "acme" },
      membership: { role: "member" },
      session: { user: { id: "user" } },
    });
    mocks.target.mockResolvedValue({
      project: {
        id: "project",
        protocolName: "acme:analytics",
        endpointSlug: "acme-analytics-production",
      },
      target: { project: "acme:analytics", environment: "production" },
    });
    mocks.mode.mockResolvedValue("chat");
    mocks.connected.mockResolvedValue(true);
  });
  it("starts a member's first draft and opens the chat on its address, so it is drawn once", async () => {
    mocks.version.mockResolvedValue({ currentVersion: null });
    mocks.drafts.mockResolvedValue([]);
    mocks.open.mockResolvedValue({ id: "created" });
    await expect(render()).rejects.toThrow("redirect:/chat?draft=created");
    expect(mocks.open).toHaveBeenCalledWith(
      expect.objectContaining({ project: expect.anything() }),
      "user",
    );
  });
  it("says why the first draft couldn't start", async () => {
    mocks.version.mockResolvedValue({ currentVersion: null });
    mocks.drafts.mockResolvedValue([]);
    mocks.open.mockResolvedValue({
      error: "ClickHouse could not be reached: timeout",
      connection: true,
    });
    const html = await render();
    expect(html).toContain('role="alert"');
    expect(html).toContain("Couldn&#x27;t reach ClickHouse");
    // The prefix is the title, so the detail doesn't repeat it.
    expect(html).not.toContain("ClickHouse could not be reached");
    expect(html).toContain("timeout");
    expect(html).toContain('href="/chat"');
    // Only admins can change the connection.
    expect(html).not.toContain("Check connection");
    expect(html).not.toContain("data-draft");
  });
  it("offers an admin the connection when ClickHouse can't be reached", async () => {
    mocks.context.mockResolvedValue({
      organization: { id: "org", slug: "acme" },
      membership: { role: "admin" },
      session: { user: { id: "user" } },
    });
    mocks.version.mockResolvedValue({ currentVersion: null });
    mocks.drafts.mockResolvedValue([]);
    mocks.open.mockResolvedValue({
      error: "ClickHouse could not be reached: timeout",
      connection: true,
    });
    const html = await render();
    expect(html).toContain('href="/settings/clickhouse"');
    expect(html).toContain("Check connection");
  });
  it("doesn't say ClickHouse was unreachable when the saved connection couldn't be used", async () => {
    mocks.context.mockResolvedValue({
      organization: { id: "org", slug: "acme" },
      membership: { role: "admin" },
      session: { user: { id: "user" } },
    });
    mocks.version.mockResolvedValue({ currentVersion: null });
    mocks.drafts.mockResolvedValue([]);
    mocks.open.mockResolvedValue({
      error: "hypequery couldn't find this project's saved ClickHouse connection.",
      connection: true,
    });
    const html = await render();
    expect(html).toContain("Couldn&#x27;t use the ClickHouse connection");
    expect(html).not.toContain("reach ClickHouse");
    expect(html).toContain("Check connection");
  });
  it("names other failures to open the chat without the connection link", async () => {
    mocks.context.mockResolvedValue({
      organization: { id: "org", slug: "acme" },
      membership: { role: "admin" },
      session: { user: { id: "user" } },
    });
    mocks.version.mockResolvedValue({ currentVersion: null });
    mocks.drafts.mockResolvedValue([]);
    mocks.open.mockResolvedValue({ error: "Could not load the data model.", connection: false });
    const html = await render();
    expect(html).toContain("Couldn&#x27;t open the chat");
    expect(html).toContain("Could not load the data model.");
    expect(html).not.toContain("Check connection");
  });
  it("resumes the current user's first draft instead of creating another", async () => {
    mocks.version.mockResolvedValue({ currentVersion: null });
    mocks.drafts.mockResolvedValue([
      {
        id: "someone-else",
        source: "chat",
        createdByUserId: "other",
      },
      { id: "mine", source: "chat", createdByUserId: "user" },
    ]);
    await expect(render()).rejects.toThrow("redirect:/chat?draft=mine");
    expect(mocks.open).not.toHaveBeenCalled();
  });
  it("requires a connection before starting the first draft", async () => {
    mocks.version.mockResolvedValue({ currentVersion: null });
    mocks.drafts.mockResolvedValue([]);
    mocks.connected.mockResolvedValue(false);
    await expect(render()).rejects.toThrow("redirect:/onboarding/clickhouse");
  });
  it("requires a connection before opening a named first-deployment draft", async () => {
    mocks.connected.mockResolvedValue(false);
    await expect(render("draft-a")).rejects.toThrow("redirect:/onboarding/clickhouse");
    expect(mocks.named).not.toHaveBeenCalled();
  });
  it("opens exactly the selected named draft, loaded with the page", async () => {
    mocks.named.mockResolvedValue({ id: "draft-a", name: "Revenue", source: "chat" });
    mocks.state.mockResolvedValue({ deploymentDraftId: "draft-a" });
    expect(await render("draft-a")).toContain(
      'data-state="draft-a" data-draft="draft-a" data-shell="true"',
    );
    expect(mocks.state).toHaveBeenCalledWith(
      expect.anything(),
      { userId: "user", organizationSlug: "acme", role: "member" },
      "draft-a",
      expect.any(Function),
      expect.any(Function),
    );
    expect(mocks.named).toHaveBeenCalledWith(
      "project",
      { project: "acme:analytics", environment: "production" },
      "draft-a",
    );
    expect(mocks.own).not.toHaveBeenCalled();
  });
  it("does not fall back after deletion or foreign selection", async () => {
    mocks.named.mockResolvedValue(undefined);
    expect(await render("missing")).toContain("Draft not found");
    expect(mocks.own).not.toHaveBeenCalled();
  });
  it("routes code drafts to the read-only viewer", async () => {
    mocks.named.mockResolvedValue({ id: "code-draft", source: "code" });
    await expect(render("code-draft")).rejects.toThrow("redirect:/datasets?draft=code-draft");
  });
  it("shows Published chat without a draft, offering only the project's chat drafts", async () => {
    mocks.version.mockResolvedValue({ currentRevision: "r", currentVersion: "v42" });
    mocks.drafts.mockResolvedValue([
      { id: "chat-a", name: "a", source: "chat" },
      { id: "code-b", name: "b", source: "code" },
    ]);
    const html = await render();
    expect(html).toContain('data-published="true"');
    expect(html).toContain('data-drafts="chat-a"');
    expect(html).toContain('data-welcome="false"');
    expect(mocks.own).not.toHaveBeenCalled();
  });
  it("summarises what went live after the first publish", async () => {
    mocks.version.mockResolvedValue({ currentRevision: "r", currentVersion: "v1" });
    mocks.drafts.mockResolvedValue([]);
    mocks.active.mockResolvedValue({
      deployment: {
        datasets: [
          {
            name: "orders",
            measures: [],
            dimensions: [],
            tenant: { kind: "required", field: "org_id" },
          },
        ],
      },
    });
    const html = await render(undefined, { published: "1" });
    expect(html).toContain('data-welcome="true"');
    expect(html).toContain('data-mcp="https://acme-analytics-production.hypequery.app/mcp"');
    expect(html).toContain('data-keys="false"');
    expect(html).toContain('data-answers="0"');
    expect(await render(undefined, { published: "0" })).toContain('data-welcome="false"');
    // The composer offers what is published after @.
    expect(html).toContain('data-datasets="orders"');
    expect(await render()).toContain('data-welcome="false"');
  });
  it("requires a session before resolving the published landing", async () => {
    mocks.context.mockResolvedValue(null);
    await expect(render(undefined, { published: "1" })).rejects.toThrow("redirect:/login");
    expect(mocks.target).not.toHaveBeenCalled();
    expect(mocks.active).not.toHaveBeenCalled();
  });
  it("does not show a welcome without an active release", async () => {
    mocks.version.mockResolvedValue({ currentVersion: "v1" });
    mocks.drafts.mockResolvedValue([]);
    mocks.active.mockResolvedValue(undefined);
    expect(await render(undefined, { published: "1" })).toContain('data-welcome="false"');
  });
  it("keeps code-owned projects out of chat", async () => {
    mocks.mode.mockResolvedValue("code");
    await expect(render()).rejects.toThrow("redirect:/datasets");
  });
  it("gives Analysts Production's chat, never a draft, and no model", async () => {
    mocks.context.mockResolvedValue({
      organization: { id: "org" },
      membership: { role: "analyst" },
      session: { user: { id: "analyst" } },
    });
    mocks.version.mockResolvedValue({ currentVersion: "v3" });
    mocks.active.mockResolvedValue({ deployment: { datasets: [] } });
    const html = await render("draft-a");
    expect(html).toContain('data-published="true"');
    expect(html).toContain('data-hidden="true"');
    expect(html).toContain('data-drafts=""');
    expect(mocks.named).not.toHaveBeenCalled();
    expect(mocks.drafts).not.toHaveBeenCalled();
  });
  it("opens the dashboard named in the URL beside the chat", async () => {
    mocks.version.mockResolvedValue({ currentVersion: "v3" });
    mocks.drafts.mockResolvedValue([]);
    mocks.active.mockResolvedValue({ deployment: { datasets: [] } });
    const id = "7d0c2c1e-3b8a-4f6e-9a51-2c4d6e8f0a1b";
    expect(await render(undefined, { dashboard: id })).toContain(`data-dashboard="${id}"`);
    expect(await render(undefined, { dashboard: "not-an-id" })).toContain('data-dashboard=""');
  });
  it("tells an Analyst when nothing is published yet", async () => {
    mocks.context.mockResolvedValue({
      organization: { id: "org" },
      membership: { role: "analyst" },
      session: { user: { id: "analyst" } },
    });
    mocks.version.mockResolvedValue({ currentVersion: null });
    expect(await render()).toContain("Nothing is published yet");
  });
  it("sends an Analyst on a code-managed project to their dashboards", async () => {
    mocks.context.mockResolvedValue({
      organization: { id: "org" },
      membership: { role: "analyst" },
      session: { user: { id: "analyst" } },
    });
    mocks.mode.mockResolvedValue("code");
    await expect(render()).rejects.toThrow("redirect:/dashboards");
  });
});
