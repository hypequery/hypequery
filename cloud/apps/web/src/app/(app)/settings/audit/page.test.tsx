import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getOrganizationContext: vi.fn(),
  listAuditEvents: vi.fn(),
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

  afterEach(() => vi.unstubAllEnvs());

  it("offers the export beside the log", async () => {
    expect(await render()).toContain('href="/api/audit-events/export"');
  });

  it("does not exist on a self-hosted instance without a licence, and reads nothing", async () => {
    vi.stubEnv("HYPEQUERY_CLOUD_REGION", "");
    await expect(render()).rejects.toThrow("not found");
    expect(mocks.getOrganizationContext).not.toHaveBeenCalled();
    expect(mocks.listAuditEvents).not.toHaveBeenCalled();
  });

  it("is there on a licensed self-hosted instance", async () => {
    vi.stubEnv("HYPEQUERY_CLOUD_REGION", "");
    vi.stubEnv("HYPEQUERY_EE_LICENSE_KEY", "hq_pro_example");
    const html = await render();
    expect(html).toContain("Adam Admin");
    expect(html).toContain('href="/api/audit-events/export"');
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
