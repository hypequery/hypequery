import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect, vi } from "vitest";
const location = vi.hoisted(() => ({ pathname: "/datasets", query: "" }));
vi.mock("next/navigation", () => ({
  usePathname: () => location.pathname,
  useSearchParams: () => new URLSearchParams(location.query),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
import { AppShell } from "./app-shell";
import { SettingsNavigation } from "@/components/settings/settings-navigation";
import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";
const target = {
  project: {
    id: "project",
    name: "Analytics",
    slug: "analytics",
    protocolName: "acme:analytics",
    endpointSlug: "acme-analytics",
    currentRevision: "revision-2",
  },
  target: { project: "acme:analytics", environment: "production" },
} as ProvisionedDeploymentTarget;
function render(
  role = "owner",
  managedBy: "chat" | "code" = "chat",
  published = true,
  deploymentTarget: ProvisionedDeploymentTarget = target,
  customerAccessDone: boolean | null = null,
  feedbackEnabled = true,
) {
  return renderToStaticMarkup(
    <AppShell
      deploymentTargets={[deploymentTarget]}
      selectedProjectId="project"
      userEmail="owner@example.com"
      role={role}
      managedBy={managedBy}
      drafts={[{ id: "draft-one", name: "Revenue update", source: "chat" }]}
      published={published}
      customerAccessDone={customerAccessDone}
      customerOrigin="https://acme-main.customers.example.com"
      feedbackEnabled={feedbackEnabled}
    >
      <div data-page={location.pathname}>Current page</div>
    </AppShell>,
  );
}
describe("the header's Inbox", () => {
  it("sits right after Connect for Owners, Admins and Developers, on code projects too", () => {
    location.pathname = "/dashboards";
    location.query = "";
    for (const [role, managedBy] of [
      ["owner", "chat"],
      ["admin", "code"],
      ["member", "chat"],
    ] as const) {
      const html = render(role, managedBy);
      const connect = html.search(/Connect(<\/span>)?<\/button>/);
      const inbox = html.indexOf('href="/inbox"');
      expect(connect, role).toBeGreaterThan(-1);
      expect(inbox, role).toBeGreaterThan(connect);
      expect(html).toContain('aria-label="Inbox"');
    }
  });
  it("is not there for Analysts", () => {
    location.pathname = "/dashboards";
    expect(render("analyst")).not.toContain('href="/inbox"');
  });
});

describe("app shell v2", () => {
  it("keeps beta feedback available throughout the authenticated shell", () => {
    location.pathname = "/datasets";
    const html = render();
    expect(html).toContain('aria-label="Feedback"');
    // The header's backdrop blur would anchor a fixed child to the header, so
    // the floating pill is mounted after it, and the header keeps the icon.
    const headerEnd = html.indexOf("</header>");
    expect(html.indexOf('data-slot="feedback-header"')).toBeGreaterThan(-1);
    expect(html.indexOf('data-slot="feedback-header"')).toBeLessThan(headerEnd);
    expect(html.indexOf('data-slot="feedback-floating"')).toBeGreaterThan(headerEnd);
  });
  it("removes beta feedback when the server kill switch is off", () => {
    location.pathname = "/datasets";
    expect(render("owner", "chat", true, target, null, false)).not.toContain("Feedback");
  });
  it("keeps Customer access out of the header; Connect offers it instead", () => {
    location.pathname = "/dashboard";
    location.query = "";
    expect(render("owner", "chat", true, target, false)).not.toContain(
      "Customer access not set up",
    );
  });
  it("keeps Data Model selected on its Review child route", () => {
    location.pathname = "/datasets/review";
    const html = render();
    expect(html).toMatch(/<a[^>]*aria-label="Data Model"[^>]*aria-current="page"/);
  });
  it("keeps project and release context without page breadcrumbs", () => {
    for (const path of [
      "/settings",
      "/deployments",
      "/settings/members",
      "/settings/clickhouse",
      "/settings/usage",
      "/settings/keys",
    ]) {
      location.pathname = path;
      const html = render();
      expect(html).not.toMatch(/<h1/);
      expect(html).toContain("Analytics");
      expect(html).toContain('aria-label="Select Production or draft"');
      expect(html).not.toContain("Settings / Deployments");
      expect(html).not.toContain("Settings / Usage");
      expect(html).not.toContain("Settings / API keys");
    }
  });
  it("places a content sidebar's toggle in the header, but the Data Model's never collapses", () => {
    // The API Explorer lists every API in a collapsible sidebar.
    location.pathname = "/apis";
    const html = render();
    expect(html).toContain('aria-label="Collapse sidebar"');
    expect(html.match(/<header[\s\S]*?<\/header>/)?.[0]).toContain("Collapse sidebar");
    location.pathname = "/settings";
    expect(render()).not.toContain('aria-label="Collapse sidebar"');
    // The Data Model's sidebar is how you move around it, so it stays open.
    location.pathname = "/datasets";
    expect(render()).not.toContain('aria-label="Collapse sidebar"');
  });
  it("shows the logo above the navigation rail on every page", () => {
    for (const path of ["/datasets", "/settings", "/apis", "/logs", "/chat"]) {
      location.pathname = path;
      expect(render()).toMatch(
        /<a [^>]*aria-label="hypequery home" class="-ml-3 flex w-12 shrink-0 justify-center/,
      );
    }
  });
  it("keeps Deployments in the rail and administrative controls in Settings", () => {
    location.pathname = "/settings";
    location.query = "";
    const html = render();
    expect(html).toContain('aria-label="Deployments"');
    for (const label of ["Usage", "API keys"]) expect(html).not.toContain(`aria-label="${label}"`);
    expect(html).toContain('aria-label="Settings"');
    const admin = renderToStaticMarkup(
      <SettingsNavigation canViewWorkspace canManageOrganization canManageKeys />,
    );
    expect(admin).not.toContain('href="/settings/deployments"');
    for (const href of [
      "/settings/members",
      "/settings/clickhouse",
      "/settings/usage",
      "/settings/keys",
    ])
      expect(admin).toContain(`href="${href}"`);
    const analyst = renderToStaticMarkup(
      <SettingsNavigation
        canViewWorkspace={false}
        canManageOrganization={false}
        canManageKeys={false}
      />,
    );
    expect(analyst).not.toContain('href="/settings/deployments"');
    expect(analyst).not.toContain('href="/settings/keys"');
    expect(analyst).not.toContain('href="/settings/usage"');
    expect(analyst).not.toContain('href="/settings/audit"');
    expect(
      renderToStaticMarkup(
        <SettingsNavigation canViewWorkspace canManageOrganization canManageKeys canReadAudit />,
      ),
    ).toContain('href="/settings/audit"');
    expect(analyst).not.toContain('href="/settings/customers"');
    expect(
      renderToStaticMarkup(
        <SettingsNavigation canViewWorkspace canManageOrganization canManageKeys canViewAccess />,
      ),
    ).toContain('href="/settings/customers"');
  });
  it("does not claim Production is selected before a version exists", () => {
    location.pathname = "/datasets";
    location.query = "";
    const html = render("owner", "chat", false);
    expect(html).toContain("Select draft");
    expect(html).not.toContain(">Production</span>");
  });
  it.each([
    "/datasets",
    "/chat",
    "/apis",
    "/logs",
    "/deployments",
    "/settings/keys",
    "/settings/usage",
    "/settings",
  ])("renders %s inside the new shell", (path) => {
    location.pathname = path;
    location.query = "";
    const html = render();
    expect(html).toContain(`data-page="${path}"`);
    expect(html).toContain('aria-label="Primary navigation"');
    expect(html).toContain('href="#workspace-content"');
    // Switch projects, or create one, from the header (it was lost with the old sidebar).
    expect(html).toContain('aria-label="Select project"');
    expect(html).toContain("Production");
    expect(html).not.toContain("v2");
  });
  it("keeps the URL-selected draft visible rather than falling back to Production", () => {
    location.pathname = "/chat";
    location.query = "draft=draft-one";
    expect(render()).toContain("Revenue update");
    location.query = "draft=deleted-draft";
    expect(render()).toContain("Draft not found");
    location.query = "draft=";
    expect(render()).toContain("Draft not found");
  });
  it("disables Dashboards, APIs and Logs until the first version is published", () => {
    location.pathname = "/datasets";
    location.query = "";
    const unpublished = {
      ...target,
      project: { ...target.project, currentRevision: null },
    } as ProvisionedDeploymentTarget;
    const html = render("owner", "chat", false, unpublished);
    for (const label of ["APIs", "Logs"])
      expect(html).toMatch(new RegExp(`<span[^>]*aria-label="${label}"[^>]*aria-disabled="true"`));
    expect(html).not.toContain('href="/logs"');
    // Dashboards are in the chat route's sidebar; code projects have no chat, so keep them here.
    expect(html).not.toContain('aria-label="Dashboards"');
    expect(render("owner", "code", false, unpublished)).toMatch(
      /<span[^>]*aria-label="Dashboards"[^>]*aria-disabled="true"/,
    );
  });
  it("keeps the draft selected through main navigation and Settings sections", () => {
    location.query = "draft=draft-one";
    for (const path of [
      "/datasets",
      "/logs",
      "/apis",
      "/settings",
      "/settings/usage",
      "/deployments",
    ]) {
      location.pathname = path;
      const html = render();
      expect(html).toContain("Revenue update");
      for (const href of ["/datasets", "/chat", "/logs", "/apis", "/settings/projects"]) {
        expect(html).toContain(`href="${href}?draft=draft-one"`);
      }
    }
    const settings = renderToStaticMarkup(
      <SettingsNavigation canViewWorkspace canManageOrganization canManageKeys />,
    );
    for (const href of [
      "/settings/projects",
      "/settings/members",
      "/settings/clickhouse",
      "/settings/usage",
      "/settings/keys",
    ]) {
      expect(settings).toContain(`href="${href}?draft=draft-one"`);
    }
    location.query = "";
    expect(render()).not.toContain("Revenue update");
  });
  it("hides Admin key controls from Developers and draft controls from code projects", () => {
    expect(render("member")).not.toContain('aria-label="API keys"');
    expect(render("member")).toContain('aria-label="Data Model"');
    const code = render("owner", "code");
    expect(code).not.toContain('aria-label="Chat"');
    expect(code).not.toContain("New draft from Production");
  });
  it("does not render model, draft, API, log or connection controls for Analysts", () => {
    const html = render("analyst");
    for (const label of [
      "Data Model",
      "Chat",
      "Dashboards",
      "APIs",
      "Logs",
      "Deployments",
      "API keys",
      "Select Production or draft",
    ])
      expect(html).not.toContain(`aria-label="${label}"`);
    expect(html).not.toContain(">Connect<");
    // Settings is a workspace view in the rail, so an Analyst has neither; their account is in the menu.
    expect(html).not.toContain('aria-label="Settings"');
    expect(html).toContain('aria-label="Open account menu"');
    expect(html).not.toContain('aria-label="Workspace navigation"');
  });
});
