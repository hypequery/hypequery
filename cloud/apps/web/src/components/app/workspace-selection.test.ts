import { describe, it, expect } from "vitest";
import {
  draftWorkspaceHref,
  workspaceNavigationHref,
  targetSwitchHref,
} from "./workspace-selection";
describe("workspace selection", () => {
  it("routes chat drafts to editing and code drafts to the read-only model", () => {
    expect(draftWorkspaceHref({ id: "immutable-id", source: "chat" })).toBe(
      "/chat?draft=immutable-id",
    );
    expect(draftWorkspaceHref({ id: "immutable-id", source: "code" })).toBe(
      "/datasets?draft=immutable-id",
    );
  });
  it("keeps draft selection in Data Model while explicit editing still opens chat", () => {
    const draft = { id: "draft/a", source: "chat" as const };
    expect(draftWorkspaceHref(draft, "/datasets")).toBe("/datasets?draft=draft%2Fa");
    expect(draftWorkspaceHref(draft, "/chat")).toBe("/chat?draft=draft%2Fa");
    expect(draftWorkspaceHref(draft)).toBe("/chat?draft=draft%2Fa");
  });
  it("clears authoring context on project changes and keeps existing page routes", () => {
    expect(targetSwitchHref("/chat")).toBe("/datasets");
    expect(targetSwitchHref("/onboarding/clickhouse")).toBe("/datasets");
    for (const path of ["/logs", "/apis", "/datasets", "/settings", "/deployments"])
      expect(targetSwitchHref(path)).toBe(path);
  });
  it("preserves workspace selection alongside page filters and anchors", () => {
    expect(workspaceNavigationHref("/logs?status=error#requests", "draft/a")).toBe(
      "/logs?status=error&draft=draft%2Fa#requests",
    );
    expect(workspaceNavigationHref("/deployments", "draft/a")).toBe("/deployments?draft=draft%2Fa");
    expect(workspaceNavigationHref("/deployments/drafts", "draft/a")).toBe(
      "/deployments/drafts?draft=draft%2Fa",
    );
    expect(workspaceNavigationHref("/dashboards", "draft/a")).toBe("/dashboards");
    expect(workspaceNavigationHref("/dashboards/abc?draft=x", "draft/a")).toBe("/dashboards/abc");
    expect(workspaceNavigationHref("/dashboards", "draft/a")).toBe("/dashboards");
    expect(workspaceNavigationHref("/settings?draft=previous", null)).toBe("/settings");
    expect(workspaceNavigationHref("/settings", "")).toBe("/settings?draft=");
  });
});

it("keeps the selected draft on Review while project changes return to Datasets", () => {
  expect(draftWorkspaceHref({ id: "selected", source: "chat" }, "/datasets/review")).toBe(
    "/datasets/review?draft=selected",
  );
  expect(draftWorkspaceHref({ id: "code", source: "code" }, "/datasets/review")).toBe(
    "/datasets/review?draft=code",
  );
  expect(targetSwitchHref("/datasets/review")).toBe("/datasets");
});

it("keeps update selection scoped to the current project", () => {
  expect(draftWorkspaceHref({ id: "other", source: "chat" }, "/datasets/update")).toBe(
    "/datasets/update?draft=other",
  );
  expect(targetSwitchHref("/datasets/update")).toBe("/datasets");
});
