import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {} }),
  usePathname: () => "/datasets",
  useSearchParams: () => new URLSearchParams(),
}));

import type { DatasetWorkspace as DatasetWorkspaceData } from "@/lib/datasets/overview";
import { orders } from "@/components/datasets/model-table.fixtures";
import { DatasetWorkspace } from "./dataset-workspace";
import { DataModelSkeleton } from "./data-model-skeleton";

const workspace = {
  target: { project: "acme:analytics", environment: "production" },
  activeReleaseIdentity: null,
  activeRevision: null,
  viewing: null,
  releases: [],
  requestedReleaseNotFound: false,
  hasOperationInProgress: false,
  activeOperationUpdatedAt: null,
  activeOperationIsLive: false,
} as unknown as DatasetWorkspaceData;

const render = (codeManaged = false) =>
  renderToStaticMarkup(
    <DatasetWorkspace
      workspace={workspace}
      codeManaged={codeManaged}
      canManage
      canConfigure
      connectionConfigured
    />,
  );

describe("DatasetWorkspace", () => {
  it("keeps loading placeholders out of the shell header", () => {
    const html = renderToStaticMarkup(<DataModelSkeleton />);
    expect(html).toContain("Loading data model");
    expect(html).not.toContain("Model context");
    expect(html).not.toContain("<header");
  });
  it("hides the AI editor for code-owned projects", () => {
    expect(render(true)).not.toContain("Edit with AI");
  });

  it("keeps extra AI and reset controls out of the datasets view", () => {
    expect(render()).not.toContain("Edit with AI");
    expect(render()).not.toContain("Reset data model");
  });

  it("shows the Data Model table for the viewed version", () => {
    const release = {
      releaseIdentity: "1a2b3c4d".padEnd(64, "0"),
      createdAt: "2026-10-12T00:00:00.000Z",
      wasActive: true,
      isLive: true,
      releaseSource: "chat",
      revision: null,
    };
    const live = {
      ...workspace,
      activeReleaseIdentity: release.releaseIdentity,
      releases: [release],
      viewing: {
        releaseIdentity: release.releaseIdentity,
        isLive: true,
        wasActive: true,
        datasetNames: ["orders"],
        datasets: [orders],
        source: null,
        releaseSource: "chat",
      },
    } as unknown as DatasetWorkspaceData;
    const html = renderToStaticMarkup(
      <DatasetWorkspace
        workspace={live}
        canManage
        canConfigure
        codeManaged={false}
        connectionConfigured
      />,
    );

    expect(html).not.toContain("Edit with AI");
    expect(html).not.toContain("Reset data model");
    expect(html).toContain("Data Model");
    expect(html).not.toContain("is locked");
    expect(html).toContain("Revenue");
    // No view switcher: the sidebar tree opens on the first dataset's measures,
    // and each of its pages is a link.
    expect(html).not.toContain('aria-label="Model view"');
    expect(html).not.toContain("Back to the data model");
    expect(html).toMatch(/aria-expanded="true"[^>]*><span[^>]*>orders</);
    expect(html).toContain('href="/datasets?dataset=orders&amp;tab=dimensions"');
    expect(html).toContain(">Measures</h2>");
    expect(html).not.toContain("Canvas view coming soon");
    expect(html).toContain(">Diagram<");
  });
  it("renders a saved draft before any release is live", () => {
    const draft = { id: "draft-id", name: "sales-model", stale: false };
    const release = {
      releaseIdentity: "b".repeat(64),
      createdAt: "2026-10-13T00:00:00.000Z",
      wasActive: false,
      isLive: false,
      releaseSource: "chat" as const,
      revision: null,
      draft,
    };
    const html = renderToStaticMarkup(
      <DatasetWorkspace
        workspace={{
          ...workspace,
          releases: [release],
          viewing: {
            ...release,
            datasetNames: ["orders"],
            datasets: [orders],
            source: null,
          },
        }}
        canManage
        canConfigure
        codeManaged={false}
        connectionConfigured
      />,
    );
    expect(html).not.toContain("Draft sales-model");
    expect(html).not.toContain("Saved preview");
    expect(html).toContain("Revenue");
    expect(html).not.toContain(">Promote</button>");
    expect(html).not.toContain("Edit draft");
    expect(html).not.toContain("is locked");
  });
});
