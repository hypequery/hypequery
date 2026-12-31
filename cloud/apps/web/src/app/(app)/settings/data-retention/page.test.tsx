import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  entitled: vi.fn(),
  retention: vi.fn(),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("not found");
  },
  redirect: (url: string) => {
    throw new Error(`redirect ${url}`);
  },
}));
vi.mock("@/lib/organizations/request-context", () => ({ getOrganizationContext: mocks.context }));
vi.mock("@/lib/billing/organization-entitlements", () => ({
  organizationHasEntitlement: mocks.entitled,
}));
vi.mock("@/lib/retention/store", () => ({ readRetention: mocks.retention }));

import DataRetentionPage from "./page";

const NOTHING_SET = { requestLogs: null, chats: null, auditLog: null };
const render = async () => renderToStaticMarkup(await DataRetentionPage());
const as = (role: string) =>
  mocks.context.mockResolvedValue({
    membership: { role },
    organization: { id: "org", name: "Acme" },
  });

beforeEach(() => {
  vi.clearAllMocks();
  as("admin");
  mocks.entitled.mockResolvedValue(true);
  mocks.retention.mockResolvedValue(NOTHING_SET);
});

describe("Settings › Data retention", () => {
  it("offers each period with its range and default, and says what a shorter one does", async () => {
    const html = await render();
    expect(html).toContain("Older data is permanently deleted.");
    expect(html).toContain("From 1 to 365. Blank is the default, 7.");
    expect(html).toContain("From 1 to 730. Blank is the default, 90.");
    expect(html).toContain("From 90 to 3650. Blank is the default, 400.");
    expect(mocks.entitled).toHaveBeenCalledWith("org", "custom-data-retention");
    expect(mocks.retention).toHaveBeenCalledWith("org");
  });

  it("doesn't exist without the feature when nothing was ever set", async () => {
    mocks.entitled.mockResolvedValue(false);
    await expect(render()).rejects.toThrow("not found");
  });

  it("keeps showing periods set before a licence ended, with only a way back to the default", async () => {
    mocks.entitled.mockResolvedValue(false);
    mocks.retention.mockResolvedValue({ ...NOTHING_SET, requestLogs: 30 });
    const html = await render();
    expect(html).toContain("still apply, and nothing is deleted early");
    expect(html).toContain("Kept for 30 days");
    expect(html).toContain("Kept for 90 days");
    expect(html.match(/<button/g)).toHaveLength(1);
    expect(html).toContain("Return to 7 days");
    expect(html).not.toContain("<input");
  });

  it("tells a Developer to ask an admin", async () => {
    as("member");
    const html = await render();
    expect(html).toContain("Ask an organisation owner or admin");
    expect(html).not.toContain("<input");
  });

  it("sends a signed-out visitor to sign in", async () => {
    mocks.context.mockResolvedValue(null);
    await expect(render()).rejects.toThrow("redirect /login");
    expect(mocks.retention).not.toHaveBeenCalled();
  });
});
