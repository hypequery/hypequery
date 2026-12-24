import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ context: vi.fn(), connection: vi.fn() }));

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn(), useRouter: vi.fn() }));
vi.mock("@/lib/organizations/request-context", () => ({ getOrganizationContext: mocks.context }));
vi.mock("@/lib/projects/provisioning", () => ({
  getDefaultDeploymentTarget: async () => ({ project: { id: "project" } }),
}));
vi.mock("@/lib/semantic-draft/draft/store", () => ({ readManagedBy: async () => null }));
vi.mock("@/lib/uploads/availability", () => ({ uploadAvailability: async () => null }));
vi.mock("@/lib/clickhouse/connection-store", () => ({ getClickHouseConnection: mocks.connection }));
vi.mock("./clickhouse-onboarding", () => ({ ClickHouseOnboarding: () => null }));
vi.mock("./read-only-connection", () => ({ ReadOnlyConnection: () => null }));

import { ClickHouseOnboarding } from "./clickhouse-onboarding";
import ClickHouseOnboardingPage from "./page";
import { ReadOnlyConnection } from "./read-only-connection";

const pageFor = async (role: string) => {
  mocks.context.mockResolvedValue({ organization: { id: "org" }, membership: { role } });
  return (await ClickHouseOnboardingPage()) as ReactElement;
};

describe("the data step", () => {
  beforeEach(() => mocks.connection.mockResolvedValue(null));

  it("offers the connection form to those who can save one", async () => {
    expect((await pageFor("owner")).type).toBe(ClickHouseOnboarding);
    expect((await pageFor("admin")).type).toBe(ClickHouseOnboarding);
  });

  it("shows a Developer the saved connection instead", async () => {
    expect(await pageFor("member")).toMatchObject({
      type: ReadOnlyConnection,
      props: { connection: null },
    });
  });
});
