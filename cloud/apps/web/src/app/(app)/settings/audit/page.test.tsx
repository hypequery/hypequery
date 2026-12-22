import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getOrganizationContext: vi.fn(),
  listAuditEvents: vi.fn(),
  organizationHasEntitlement: vi.fn(),
}));

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("not found");
  },
  redirect: (url: string) => {
    throw new Error(`redirect ${url}`);
  },
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/settings/audit",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationContext: mocks.getOrganizationContext,
}));
vi.mock("@/lib/audit/store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/audit/store")>();
  return { decodeAuditCursor: actual.decodeAuditCursor, listAuditEvents: mocks.listAuditEvents };
});
vi.mock("@/lib/billing/organization-entitlements", () => ({
  organizationHasEntitlement: mocks.organizationHasEntitlement,
}));
vi.mock("@/db", () => ({ db: {}, databaseDriver: "node-postgres" }));

import AuditLogPage from "./page";

const event = {
  id: "event-1",
  projectId: "project-1",
  actorType: "user" as const,
  actorUserId: "user-1",
  actorName: "Adam Admin",
  actorEmail: "adam@example.com",
  actorCredentialId: null,
  action: "api_key.created",
  targetType: "gateway_credential",
  targetId: "credential-1",
  metadata: {
    kind: "server",
    label: "A deliberately long key label that has to wrap on a phone",
    tokenPrefix: "hqgw_v1_abcdefgh…",
  },
  createdAt: "2026-10-20T13:25:48.815Z",
};

async function render() {
  return renderToStaticMarkup(await AuditLogPage({ searchParams: Promise.resolve({}) }));
}

function cells(html: string) {
  const row = html.match(/<tbody[^>]*>([\s\S]*?)<\/tbody>/)![1]!;
  return [...row.matchAll(/<td[^>]*class="([^"]*)"[^>]*>([\s\S]*?)<\/td>/g)].map((match) => ({
    className: match[1]!,
    text: match[2]!.replace(/<[^>]+>/g, " "),
  }));
}

describe("audit log page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getOrganizationContext.mockResolvedValue({
      membership: { role: "admin" },
      organization: { id: "organization-1", name: "Acme" },
    });
    mocks.listAuditEvents.mockResolvedValue({ events: [event], nextCursor: null });
    mocks.organizationHasEntitlement.mockResolvedValue(true);
  });

  it("keeps Who and What with the time at phone width so Details has room to wrap", async () => {
    const [when, who, what, details] = cells(await render());
    // Phone width shows only When (with Who and What stacked under it) and Details.
    expect(when!.className).not.toMatch(/\bhidden\b/);
    expect(when!.text).toContain("Adam Admin");
    expect(when!.text).toContain("Created a key");
    expect(who!.className).toMatch(/\bhidden sm:table-cell\b/);
    expect(what!.className).toMatch(/\bhidden\b.*\bsm:table-cell\b/);
    // Details wraps at words and breaks a long token only when it must.
    expect(details!.className).toContain("wrap-anywhere");
    expect(details!.className).not.toContain("break-all");
    expect(details!.text).toContain("hqgw_v1_abcdefgh…");
  });

  it("offers the export beside the log", async () => {
    expect(await render()).toContain('href="/api/audit-events/export"');
  });

  it.each(["admin", "member"])(
    "does not exist for the %s of an organisation whose plan lacks it, and reads nothing",
    async (role) => {
      mocks.getOrganizationContext.mockResolvedValue({
        membership: { role },
        organization: { id: "organization-1", name: "Acme" },
      });
      mocks.organizationHasEntitlement.mockResolvedValue(false);
      await expect(render()).rejects.toThrow("not found");
      expect(mocks.organizationHasEntitlement).toHaveBeenCalledWith(
        "organization-1",
        "audit-log-viewer",
      );
      expect(mocks.listAuditEvents).not.toHaveBeenCalled();
    },
  );

  it("shows the log without the export when the plan has only the viewer", async () => {
    mocks.organizationHasEntitlement.mockImplementation(
      async (_organization: string, entitlement: string) => entitlement === "audit-log-viewer",
    );
    const html = await render();
    expect(html).toContain("Adam Admin");
    expect(html).not.toContain("/api/audit-events/export");
  });

  it("sends a signed-out visitor to sign in before asking about a plan", async () => {
    mocks.getOrganizationContext.mockResolvedValue(null);
    await expect(render()).rejects.toThrow("redirect /login");
    expect(mocks.organizationHasEntitlement).not.toHaveBeenCalled();
  });

  it("tells a Developer to ask an admin", async () => {
    mocks.getOrganizationContext.mockResolvedValue({
      membership: { role: "member" },
      organization: { id: "organization-1", name: "Acme" },
    });
    expect(await render()).toContain("Ask an organisation owner or admin to view the audit log.");
    expect(mocks.listAuditEvents).not.toHaveBeenCalled();
  });
});
