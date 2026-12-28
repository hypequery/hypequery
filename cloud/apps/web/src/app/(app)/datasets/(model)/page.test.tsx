import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  target: vi.fn(),
  named: vi.fn(),
  preview: vi.fn(),
  inventory: vi.fn(),
  drafts: vi.fn(),
  mode: vi.fn(),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  redirect: (href: string) => {
    throw new Error(`redirect:${href}`);
  },
}));
vi.mock("@/lib/organizations/request-context", () => ({ getOrganizationContext: mocks.context }));
vi.mock("@/lib/projects/provisioning", () => ({ getDefaultDeploymentTarget: mocks.target }));
vi.mock("@/lib/datasets/overview", () => ({
  getWorkspaceDraft: mocks.named,
  getDraftDatasetInventory: mocks.preview,
  getDatasetInventory: mocks.inventory,
}));
vi.mock("@/lib/deployments/drafts", () => ({ listProjectDrafts: mocks.drafts }));
vi.mock("@/lib/semantic-draft/draft/store", () => ({ readManagedBy: mocks.mode }));
vi.mock("@/lib/semantic-draft/draft-view", () => ({ loadDraftState: async () => null }));
vi.mock("@/lib/customer-access/shared-datasets-store", () => ({
  readSharedDatasets: async () => null,
}));
vi.mock("@/lib/onboarding/preference-store", () => ({
  readOnboardingPreference: async () => null,
}));
vi.mock("@/lib/clickhouse/connection-store", () => ({ hasClickHouseConnection: async () => true }));
vi.mock("@/components/datasets/dataset-workspace", () => ({
  DatasetWorkspace: (props: {
    codeManaged: boolean;
    draftName?: string;
    selectedFile?: string;
  }) => (
    <div
      data-model="true"
      data-code={String(props.codeManaged)}
      data-name={props.draftName}
      data-file={props.selectedFile}
    />
  ),
}));
vi.mock("@/components/semantic-draft/semantic-draft-workspace", () => ({
  SemanticDraftWorkspace: (props: { initialDraftId: string; initialView: string }) => (
    <div data-editor="true" data-draft={props.initialDraftId} data-view={props.initialView} />
  ),
}));
import Page from "./page";
const render = async (params: Record<string, string> = {}) =>
  renderToStaticMarkup(await Page({ searchParams: Promise.resolve(params) }));
describe("Data Model draft navigation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.context.mockResolvedValue({
      organization: { id: "org", slug: "acme" },
      membership: { role: "owner" },
      session: { user: { id: "user" } },
    });
    mocks.target.mockResolvedValue({
      project: { id: "project" },
      target: { project: "acme:analytics", environment: "production" },
    });
    mocks.mode.mockResolvedValue("chat");
    mocks.inventory.mockResolvedValue({ activeReleaseIdentity: null });
    mocks.drafts.mockResolvedValue([]);
  });
  it.each(["chat", "code"])("renders a selected %s draft in Data Model", async (source) => {
    mocks.named.mockResolvedValue({ id: "draft-a", source });
    mocks.preview.mockResolvedValue({ source, name: "Revenue", workspace: {} });
    const result = await render({ draft: "draft-a" });
    if (source === "chat") {
      expect(result).toContain('data-editor="true"');
      expect(result).toContain('data-draft="draft-a"');
      expect(result).toContain('data-view="model"');
      expect(mocks.preview).not.toHaveBeenCalled();
      return;
    }
    expect(result).toContain('data-model="true"');
    expect(result).toContain('data-code="true"');
    expect(mocks.preview).toHaveBeenCalledWith(
      "project",
      { project: "acme:analytics", environment: "production" },
      "draft-a",
    );
  });
  it("passes a code draft file link to the source view", async () => {
    mocks.named.mockResolvedValue({ id: "draft-a", source: "code" });
    mocks.preview.mockResolvedValue({ source: "code", name: "Revenue", workspace: {} });
    expect(await render({ draft: "draft-a", file: "datasets/orders.ts" })).toContain(
      'data-file="datasets/orders.ts"',
    );
  });
  it("starts setup in the normal workspace for a new project", async () => {
    await expect(render()).rejects.toThrow("redirect:/chat");
  });
  it("opens a chat draft in its conversation when nothing is published", async () => {
    mocks.drafts.mockResolvedValue([{ id: "draft-a", source: "chat", createdByUserId: "user" }]);
    await expect(render()).rejects.toThrow("redirect:/chat?draft=draft-a");
  });
  it("keeps a chat draft in Data Model when code manages the project", async () => {
    mocks.mode.mockResolvedValue("code");
    mocks.drafts.mockResolvedValue([{ id: "draft-a", source: "chat", createdByUserId: "user" }]);
    await expect(render()).rejects.toThrow("redirect:/datasets?draft=draft-a");
  });
  it("keeps a code draft in Data Model when nothing is published", async () => {
    mocks.drafts.mockResolvedValue([{ id: "draft-a", source: "code", createdByUserId: "user" }]);
    await expect(render()).rejects.toThrow("redirect:/datasets?draft=draft-a");
  });
  it("does not redirect a missing draft to a different view or draft", async () => {
    mocks.named.mockResolvedValue(undefined);
    expect(await render({ draft: "missing" })).toContain("Draft not found");
    expect(mocks.preview).not.toHaveBeenCalled();
  });
  it("keeps unavailable code draft snapshots on Data Model with a notice", async () => {
    mocks.named.mockResolvedValue({ id: "draft-a", source: "code" });
    mocks.preview.mockResolvedValue(undefined);
    expect(await render({ draft: "draft-a" })).toContain("saved model is unavailable");
  });
  it("keeps an explicitly requested published release out of draft fallback", async () => {
    expect(await render({ deployment: "release" })).toContain('data-model="true"');
    expect(mocks.drafts).not.toHaveBeenCalled();
  });
});
