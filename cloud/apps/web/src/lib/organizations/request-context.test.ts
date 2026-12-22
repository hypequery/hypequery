import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  organization: vi.fn(),
  select: vi.fn(),
  scopes: [] as Map<string, unknown>[],
}));
// Simulate separate React render scopes to exercise our cache keys and auth
// boundaries; React owns the real cache lifetime in the server renderer.
vi.mock("react", () => ({
  cache: (fn: (...args: string[]) => unknown) => {
    const values = new Map<string, unknown>();
    mocks.scopes.push(values);
    return (...args: string[]) => {
      const key = JSON.stringify(args);
      if (!values.has(key)) values.set(key, fn(...args));
      return values.get(key);
    };
  },
}));
vi.mock("@/auth", () => ({
  auth: { api: { getSession: mocks.session, getFullOrganization: mocks.organization } },
}));
vi.mock("@/db", () => ({ db: { select: mocks.select } }));
import { getOrganizationContext, getRequestSession } from "./request-context";
function resetScope() {
  mocks.scopes.forEach((scope) => scope.clear());
}
describe("request-scoped organization reads", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetScope();
    mocks.session.mockResolvedValue({ user: { id: "user-a" } });
    mocks.organization.mockResolvedValue({ id: "org-a" });
    const query = {
      from: vi.fn(),
      where: vi.fn(),
      limit: vi.fn().mockResolvedValue([{ role: "owner" }]),
    };
    query.from.mockReturnValue(query);
    query.where.mockReturnValue(query);
    mocks.select.mockReturnValue(query);
  });
  it("shares the layout/page session and context despite cloned and reordered headers", async () => {
    const headers = new Headers({ cookie: "session=a", "x-org": "org-a" });
    await getRequestSession(headers);
    const [layout, page] = await Promise.all([
      getOrganizationContext(headers),
      getOrganizationContext(
        new Headers([
          ["x-org", "org-a"],
          ["cookie", "session=a"],
        ]),
      ),
    ]);
    expect(layout).toBe(page);
    expect(mocks.session).toHaveBeenCalledTimes(1);
    expect(mocks.organization).toHaveBeenCalledTimes(1);
    expect(mocks.select).toHaveBeenCalledTimes(1);
  });
  it("does not share reads between users or organization-selection headers", async () => {
    await getOrganizationContext(new Headers({ cookie: "session=a", "x-org": "org-a" }));
    await getOrganizationContext(new Headers({ cookie: "session=b", "x-org": "org-a" }));
    await getOrganizationContext(new Headers({ cookie: "session=a", "x-org": "org-b" }));
    expect(mocks.session).toHaveBeenCalledTimes(3);
    expect(mocks.organization).toHaveBeenCalledTimes(3);
  });
  it("reads revoked membership again on the next render", async () => {
    const headers = new Headers({ cookie: "session=a" });
    expect(await getOrganizationContext(headers)).not.toBeNull();
    resetScope();
    const query = mocks.select.mock.results[0]!.value;
    query.limit.mockResolvedValue([]);
    expect(await getOrganizationContext(headers)).toBeNull();
    expect(mocks.session).toHaveBeenCalledTimes(2);
    expect(mocks.select).toHaveBeenCalledTimes(2);
  });
  it("does not load organization or membership for an unauthenticated caller", async () => {
    mocks.session.mockResolvedValue(null);
    expect(await getOrganizationContext(new Headers())).toBeNull();
    expect(mocks.organization).not.toHaveBeenCalled();
    expect(mocks.select).not.toHaveBeenCalled();
  });
});
