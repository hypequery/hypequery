import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  select: vi.fn(),
  update: vi.fn(),
  scopes: [] as Map<string, unknown>[],
}));
vi.mock("react", () => ({
  cache: (fn: (...args: unknown[]) => unknown) => {
    const values = new Map<string, unknown>();
    mocks.scopes.push(values);
    return (...args: unknown[]) => {
      const key = JSON.stringify(args);
      if (!values.has(key)) values.set(key, fn(...args));
      return values.get(key);
    };
  },
}));
vi.mock("@/db", () => ({ db: { select: mocks.select, update: mocks.update } }));
import {
  getDefaultDeploymentTarget,
  listDeploymentTargets,
  EndpointSlugTakenError,
  ProjectExistsError,
  updateDeploymentTarget,
} from "./provisioning";
function query(rows: unknown[]) {
  const result = Promise.resolve(rows);
  const builder: Record<string, unknown> = { then: result.then.bind(result) };
  for (const method of ["from", "innerJoin", "where", "orderBy"])
    builder[method] = vi.fn().mockReturnValue(builder);
  return builder;
}
const rows = ["analytics", "billing"].map((id) => ({
  id,
  organizationId: "org",
  name: id,
  slug: id,
  protocolName: `acme:${id}`,
  endpointSlug: `acme-${id}`,
  currentRevision: null,
}));
describe("request-scoped project selection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.scopes.forEach((scope) => scope.clear());
    mocks.select.mockReturnValue(query(rows));
  });
  it("shares the ordered inventory between shell and page selection", async () => {
    const [target, inventory] = await Promise.all([
      getDefaultDeploymentTarget("org", new Headers({ cookie: "hypequery-project=billing" })),
      listDeploymentTargets("org"),
    ]);
    expect(target).toBe(inventory[1]);
    expect(mocks.select).toHaveBeenCalledTimes(1);
  });
  it("keeps project selections distinct while reusing the same organization inventory", async () => {
    expect((await getDefaultDeploymentTarget("org", new Headers()))?.project.id).toBe("analytics");
    expect(
      (
        await getDefaultDeploymentTarget(
          "org",
          new Headers({ cookie: "hypequery-project=billing" }),
        )
      )?.project.id,
    ).toBe("billing");
    expect(mocks.select).toHaveBeenCalledTimes(1);
  });
  it("falls back for deleted or foreign project cookies without resolving another organization's project", async () => {
    expect(
      (
        await getDefaultDeploymentTarget(
          "org",
          new Headers({ cookie: "hypequery-project=foreign" }),
        )
      )?.project.id,
    ).toBe("analytics");
    expect(mocks.select).toHaveBeenCalledTimes(1);
  });
  it("does not share inventories across organizations or render scopes", async () => {
    await listDeploymentTargets("org-a");
    await listDeploymentTargets("org-b");
    expect(mocks.select).toHaveBeenCalledTimes(2);
    mocks.scopes.forEach((scope) => scope.clear());
    await listDeploymentTargets("org-a");
    expect(mocks.select).toHaveBeenCalledTimes(3);
  });
  it("renames the selected project, never the organization's oldest", async () => {
    const where = vi.fn();
    const set = vi.fn();
    mocks.update.mockReturnValue({
      set: set.mockReturnValue({
        where: where.mockReturnValue({
          returning: vi.fn().mockResolvedValue([{ ...rows[1], name: "Billing data" }]),
        }),
      }),
    });
    const updated = await updateDeploymentTarget(
      // A fresh protocol name would use this slug; keeping billing's proves it was selected.
      { id: "org", slug: "renamed-org" },
      new Headers({ cookie: "hypequery-project=billing" }),
      { project: { name: "Billing data", slug: "billing" } },
    );
    expect(updated?.project.id).toBe("billing");
    expect(set).toHaveBeenCalledWith({
      name: "Billing data",
      slug: "billing",
      protocolName: "acme:billing",
    });
  });

  it.each([
    ["the project slug", undefined, ProjectExistsError],
    ["the address", "acme-billing", EndpointSlugTakenError],
  ])("says %s is taken when a rename collides", async (_taken, endpointSlug, expected) => {
    const returning = vi
      .fn()
      .mockRejectedValue(new Error("query failed", { cause: { code: "23505" } }));
    mocks.update.mockReturnValue({ set: () => ({ where: () => ({ returning }) }) });
    await expect(
      updateDeploymentTarget(
        { id: "org", slug: "acme" },
        new Headers({ cookie: "hypequery-project=billing" }),
        { project: { name: "Billing", slug: "sales" }, endpointSlug },
      ),
    ).rejects.toThrow(expected);
  });
});
