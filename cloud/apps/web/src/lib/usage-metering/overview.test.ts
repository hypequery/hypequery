import { describe, expect, it } from "vitest";
import {
  summarizeEmbedChatUsage,
  summarizeOrganizationUsage,
  summarizeTenantUsage,
  usageQueryStart,
} from "./overview";

describe("organization usage overview", () => {
  it("uses UTC calendar months and fills days without events", () => {
    const now = new Date("2026-03-02T01:00:00Z");
    expect(usageQueryStart(now).toISOString()).toBe("2026-02-01T00:00:00.000Z");
    const overview = summarizeOrganizationUsage(
      [
        { day: "2026-02-28", transport: "rest", total: 9n },
        { day: "2026-03-01", transport: "rest", total: 2n },
        { day: "2026-03-01", transport: "mcp", total: 3n },
        { day: "2026-03-02", transport: "mcp", total: 1n },
      ],
      now,
    );
    expect(overview).toMatchObject({
      currentMonth: "2026-03",
      previousMonth: "2026-02",
      currentTotal: 6n,
      previousTotal: 9n,
      restTotal: 2n,
      mcpTotal: 4n,
      days: [
        { day: "2026-03-01", rest: 2n, mcp: 3n, total: 5n },
        { day: "2026-03-02", rest: 0n, mcp: 1n, total: 1n },
      ],
    });
  });

  it("shows zero usage without relying on request history", () => {
    const overview = summarizeOrganizationUsage([], new Date("2026-01-03T18:00:00Z"));
    expect(overview.currentTotal).toBe(0n);
    expect(overview.previousTotal).toBe(0n);
    expect(overview.days).toHaveLength(3);
    expect(overview.days.every((day) => day.total === 0n)).toBe(true);
  });

  it("ignores days outside the two reported periods", () => {
    const overview = summarizeOrganizationUsage(
      [
        { day: "2025-11-30", transport: "mcp", total: 100n },
        { day: "2026-01-02", transport: "rest", total: 100n },
      ],
      new Date("2026-01-01T12:00:00Z"),
    );
    expect(overview.currentTotal).toBe(0n);
    expect(overview.previousTotal).toBe(0n);
  });
});

describe("tenant usage overview", () => {
  const labels = (tenantName: string | null) => ({
    tenantName,
    projectName: "analytics",
  });
  const now = new Date("2026-03-15T00:00:00Z");

  it("splits this month by tenant and counts connected tenants per month", () => {
    const overview = summarizeTenantUsage(
      [
        {
          month: "2026-03",
          projectId: "e1",
          tenantKey: "acme",
          rest: 3n,
          mcp: 2n,
          endUsers: 2,
          labels: labels("Acme"),
        },
        {
          month: "2026-03",
          projectId: "e1",
          tenantKey: "globex",
          rest: 7n,
          mcp: 0n,
          endUsers: 0,
          labels: labels(null),
        },
        {
          month: "2026-03",
          projectId: "e1",
          tenantKey: null,
          rest: 4n,
          mcp: 1n,
          endUsers: 0,
          labels: labels(null),
        },
        // The same key in another project is another tenant.
        {
          month: "2026-02",
          projectId: "e2",
          tenantKey: "acme",
          rest: 1n,
          mcp: 0n,
          endUsers: 1,
          labels: labels("Acme"),
        },
        {
          month: "2026-02",
          projectId: "e1",
          tenantKey: "acme",
          rest: 1n,
          mcp: 0n,
          endUsers: 1,
          labels: labels("Acme"),
        },
        {
          month: "2026-01",
          projectId: "e1",
          tenantKey: "old",
          rest: 9n,
          mcp: 0n,
          endUsers: 0,
          labels: labels(null),
        },
      ],
      [
        // A grant with no query this month still connects its tenant.
        {
          projectId: "e1",
          tenantKey: "initech",
          current: true,
          previous: true,
          labels: labels("Initech"),
        },
        {
          projectId: "e1",
          tenantKey: "acme",
          current: true,
          previous: false,
          labels: labels("Acme"),
        },
        {
          projectId: "e1",
          tenantKey: "revoked",
          current: false,
          previous: true,
          labels: labels(null),
        },
      ],
      now,
    );
    expect(overview.connectedTenants).toEqual({ current: 3, previous: 4 });
    expect(overview.unscoped).toEqual({ rest: 4n, mcp: 1n, total: 5n });
    expect(
      overview.tenants.map(({ tenantKey, total, endUsers, mcpGrant }) => ({
        tenantKey,
        total,
        endUsers,
        mcpGrant,
      })),
    ).toEqual([
      { tenantKey: "globex", total: 7n, endUsers: 0, mcpGrant: false },
      { tenantKey: "acme", total: 5n, endUsers: 2, mcpGrant: true },
      { tenantKey: "initech", total: 0n, endUsers: 0, mcpGrant: true },
    ]);
  });

  it("has no connected tenants without grants or tenant-scoped usage", () => {
    const overview = summarizeTenantUsage(
      [
        {
          month: "2026-03",
          projectId: "e1",
          tenantKey: null,
          rest: 2n,
          mcp: 0n,
          endUsers: 0,
          labels: labels(null),
        },
      ],
      [],
      now,
    );
    expect(overview.connectedTenants).toEqual({ current: 0, previous: 0 });
    expect(overview.tenants).toEqual([]);
  });
});

describe("embedded chat usage overview", () => {
  const labels = { tenantName: null, projectName: "Shop" };
  const row = (month: string, tenantKey: string, counted: bigint, projectId = "env-1") => ({
    month,
    projectId,
    tenantKey,
    messages: 2n,
    inputTokens: counted * 3n,
    outputTokens: counted / 10n,
    countedTokens: counted,
    labels,
  });

  it("totals both months and lists this month's tenants, most tokens first", () => {
    const overview = summarizeEmbedChatUsage(
      [
        row("2026-02", "acme", 1_000n),
        row("2026-03", "acme", 100n),
        row("2026-03", "globex", 500n),
        // The same key in another project is another tenant.
        row("2026-03", "acme", 50n, "env-2"),
        row("2026-01", "acme", 9_999n),
      ],
      new Date("2026-03-15T12:00:00Z"),
    );
    expect(overview.currentMonth).toBe("2026-03");
    expect(overview.current).toEqual({
      messages: 6n,
      inputTokens: 1_950n,
      outputTokens: 10n + 50n + 5n,
      countedTokens: 650n,
    });
    expect(overview.previous.countedTokens).toBe(1_000n);
    expect(
      overview.tenants.map((tenant) => [tenant.projectId, tenant.tenantKey, tenant.countedTokens]),
    ).toEqual([
      ["env-1", "globex", 500n],
      ["env-1", "acme", 100n],
      ["env-2", "acme", 50n],
    ]);
    expect(overview.tenants[0]).toMatchObject({ projectName: "Shop", messages: 2n });
  });

  it("is empty without embedded chat and refuses negative counts", () => {
    const now = new Date("2026-03-15T12:00:00Z");
    expect(summarizeEmbedChatUsage([], now).tenants).toEqual([]);
    expect(() => summarizeEmbedChatUsage([row("2026-03", "acme", -1n)], now)).toThrow();
  });
});
