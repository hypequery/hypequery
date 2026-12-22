import { describe, expect, it, vi } from "vitest";

import { initializeInstance, type InitStore } from "./init";
import { parseInitConfig, type InitConfig } from "./init-config";

const full = {
  HYPEQUERY_INIT_USER_EMAIL: "Owner@Example.com",
  HYPEQUERY_INIT_USER_PASSWORD: "a-long-enough-password",
  HYPEQUERY_INIT_ORG_NAME: "Acme Analytics",
  HYPEQUERY_INIT_CLICKHOUSE_URL: "http://clickhouse:8123",
  HYPEQUERY_INIT_CLICKHOUSE_USERNAME: "reader",
  HYPEQUERY_INIT_CLICKHOUSE_PASSWORD: "generated-for-this-test",
  HYPEQUERY_INIT_CLICKHOUSE_DATABASE: "analytics",
};

function parse(environment: Record<string, string>) {
  const errors: string[] = [];
  return { config: parseInitConfig(environment, errors), errors };
}

describe("init configuration", () => {
  it("is absent when nothing is set", () => {
    expect(parse({ DATABASE_URL: "postgresql://x/y" })).toEqual({ config: null, errors: [] });
  });

  it("reads an account, a workspace and a connection", () => {
    const { config, errors } = parse(full);
    expect(errors).toEqual([]);
    expect(config).toEqual({
      user: { email: "owner@example.com", password: "a-long-enough-password", name: "Admin" },
      workspace: {
        organizationName: "Acme Analytics",
        slug: "acme-analytics",
        projectName: "Analytics",
      },
      clickhouse: {
        host: "http://clickhouse:8123",
        username: "reader",
        password: "generated-for-this-test",
        database: "analytics",
      },
    });
  });

  it("creates only the account when that is all that's asked", () => {
    const { config, errors } = parse({
      HYPEQUERY_INIT_USER_EMAIL: "owner@example.com",
      HYPEQUERY_INIT_USER_PASSWORD: "a-long-enough-password",
      HYPEQUERY_INIT_USER_NAME: "Ops",
    });
    expect(errors).toEqual([]);
    expect(config).toMatchObject({ user: { name: "Ops" }, workspace: null, clickhouse: null });
  });

  it.each([
    [
      { HYPEQUERY_INIT_ORG_NAME: "Acme" },
      /USER_EMAIL and HYPEQUERY_INIT_USER_PASSWORD are required/,
    ],
    [{ ...full, HYPEQUERY_INIT_USER_PASSWORD: "short" }, /at least 10 characters/],
    [{ ...full, HYPEQUERY_INIT_USER_EMAIL: "not-an-address" }, /must be an email address/],
    [{ ...full, HYPEQUERY_INIT_ORG_SLUG: "api" }, /can't be a project's hostname/],
    [{ ...full, HYPEQUERY_INIT_ORG_NAME: "" }, /needs HYPEQUERY_INIT_ORG_NAME/],
    [{ ...full, HYPEQUERY_INIT_CLICKHOUSE_URL: "clickhouse" }, /are required together/],
    [{ ...full, HYPEQUERY_INIT_CLICKHOUSE_DATABASE: "" }, /are required together/],
  ])("refuses %j", (environment, message) => {
    expect(parse(environment as Record<string, string>).errors.join("\n")).toMatch(message);
  });
});

function store(state: {
  users?: Record<string, string>;
  organizations?: Record<string, string>;
  manages?: boolean;
  connected?: boolean;
  failures?: number;
}) {
  const users = { ...state.users };
  const organizations = { ...state.organizations };
  let connected = state.connected ?? false;
  let failures = state.failures ?? 0;
  const fake: InitStore = {
    findUserId: vi.fn(async (email) => users[email] ?? null),
    createUser: vi.fn(async (user) => (users[user.email] = "user-1")),
    findOrganizationId: vi.fn(async (slug) => organizations[slug] ?? null),
    managesOrganization: vi.fn(async () => state.manages ?? true),
    createOrganization: vi.fn(async ({ slug }) => (organizations[slug] = "org-1")),
    ensureProject: vi.fn(async ({ organizationId }) => ({
      organizationId,
      projectId: "project-1",
    })),
    hasConnection: vi.fn(async () => connected),
    saveConnection: vi.fn(async () => {
      if (failures > 0) {
        failures -= 1;
        return { saved: false as const, message: "connection refused" };
      }
      connected = true;
      return { saved: true as const };
    }),
  };
  return fake;
}

const config = parse(full).config as InitConfig;
const options = () => ({ log: vi.fn(), wait: vi.fn(async () => undefined) });

describe("headless init", () => {
  it("creates the account, organisation, project and connection on an empty instance", async () => {
    const fake = store({});
    const run = options();
    await initializeInstance(config, fake, run);
    expect(fake.createUser).toHaveBeenCalledWith(config.user);
    expect(fake.createOrganization).toHaveBeenCalledWith({
      name: "Acme Analytics",
      slug: "acme-analytics",
      userId: "user-1",
    });
    expect(fake.ensureProject).toHaveBeenCalledWith({
      organizationId: "org-1",
      slug: "acme-analytics",
      projectName: "Analytics",
    });
    expect(fake.saveConnection).toHaveBeenCalledWith(
      { organizationId: "org-1", projectId: "project-1" },
      "user-1",
      config.clickhouse,
    );
  });

  it("changes nothing the second time", async () => {
    const fake = store({});
    await initializeInstance(config, fake, options());
    vi.mocked(fake.createUser).mockClear();
    vi.mocked(fake.createOrganization).mockClear();
    vi.mocked(fake.saveConnection).mockClear();
    await initializeInstance(config, fake, options());
    expect(fake.createUser).not.toHaveBeenCalled();
    expect(fake.createOrganization).not.toHaveBeenCalled();
    expect(fake.saveConnection).not.toHaveBeenCalled();
  });

  it("never resets an existing account or replaces a connection", async () => {
    const fake = store({
      users: { "owner@example.com": "user-9" },
      organizations: { "acme-analytics": "org-9" },
      connected: true,
    });
    await initializeInstance(config, fake, options());
    expect(fake.createUser).not.toHaveBeenCalled();
    expect(fake.createOrganization).not.toHaveBeenCalled();
    expect(fake.saveConnection).not.toHaveBeenCalled();
  });

  it("leaves alone an organisation its user can't manage", async () => {
    const fake = store({ organizations: { "acme-analytics": "org-9" }, manages: false });
    const run = options();
    await initializeInstance(config, fake, run);
    expect(fake.managesOrganization).toHaveBeenCalledWith("user-1", "org-9");
    expect(fake.ensureProject).not.toHaveBeenCalled();
    expect(fake.saveConnection).not.toHaveBeenCalled();
    expect(run.log).toHaveBeenCalledWith(expect.stringContaining("left alone"));
  });

  it("stops at the account when no workspace is asked for", async () => {
    const fake = store({});
    await initializeInstance({ ...config, workspace: null, clickhouse: null }, fake, options());
    expect(fake.createUser).toHaveBeenCalled();
    expect(fake.findOrganizationId).not.toHaveBeenCalled();
  });

  it("waits for a ClickHouse that is still starting", async () => {
    const fake = store({ failures: 2 });
    const run = options();
    await initializeInstance(config, fake, run);
    expect(fake.saveConnection).toHaveBeenCalledTimes(3);
    expect(run.wait).toHaveBeenCalledTimes(2);
  });

  it("reports an unreachable ClickHouse without failing the start", async () => {
    const fake = store({ failures: 99 });
    const run = options();
    await expect(
      initializeInstance(config, fake, { ...run, connectionAttempts: 3 }),
    ).resolves.toBeUndefined();
    expect(fake.saveConnection).toHaveBeenCalledTimes(3);
    expect(run.log).toHaveBeenCalledWith(expect.stringContaining("connection refused"));
  });
});
