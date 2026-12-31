import { describe, expect, it, vi } from "vitest";
import {
  deleteRetentionBatch,
  enforceRetention,
  HISTORY_RETENTION_DAYS,
  RETENTION_RULES,
} from "./cleanup-retention.mjs";

const NOW = new Date("2026-11-14T00:00:00.000Z");
const rule = (name: string) => RETENTION_RULES.find((candidate) => candidate.name === name)!;

describe("data retention sweep", () => {
  it("covers each data class the policy gives a period without its own job", () => {
    expect(RETENTION_RULES.map((candidate) => candidate.table)).toEqual([
      "mcp_session",
      "connection_link",
      "cli_authorization_request",
      "cli_authorization_code",
      "oauth_authorization_request",
      "oauth_authorization_code",
      "tenant_mcp_authorization",
      "tenant_mcp_token",
      '"session"',
      "verification",
      "oauth_client_assertion",
      "invitation",
      "tenant_mcp_grant",
      "onboarding_entry",
      "deployment_bundle",
      "encrypted_secret",
      "usage_meter_event",
      "embed_chat_usage",
      "semantic_chat_usage",
      "audit_event",
    ]);
    // Request logs and threads keep their own jobs.
    for (const table of ["gateway_request_log", "embed_thread", "assistant_thread"])
      expect(RETENTION_RULES.some((candidate) => candidate.table === table)).toBe(false);
  });

  it("deletes a bounded, parameterized batch at each rule's cutoff", async () => {
    const query = vi.fn().mockResolvedValue({ rowCount: 3 });
    expect(await deleteRetentionBatch({ query }, rule("mcpSessions"), NOW, 10)).toBe(3);
    expect(query.mock.calls[0]![0]).toContain("DELETE FROM mcp_session");
    expect(query.mock.calls[0]![0]).toContain("WHERE expires_at < $1 LIMIT $2");
    expect(query.mock.calls[0]![1]).toEqual([NOW, 10]);

    await deleteRetentionBatch({ query }, rule("revokedTenantMcpGrants"), NOW, 10);
    expect(query.mock.calls[1]![1]).toEqual([new Date("2026-08-16T00:00:00.000Z"), 10]);

    await deleteRetentionBatch({ query }, rule("usageMeterEvents"), NOW, 10);
    expect(query.mock.calls[2]![1]![0]).toEqual(
      new Date(NOW.getTime() - HISTORY_RETENTION_DAYS * 24 * 60 * 60 * 1_000),
    );

    // Better Auth's naive timestamps get a day's grace.
    await deleteRetentionBatch({ query }, rule("sessions"), NOW, 10);
    expect(query.mock.calls[3]![1]).toEqual([new Date("2026-11-13T00:00:00.000Z"), 10]);
  });

  it("deletes audit events on each organisation's own period, and usage on the fixed one", async () => {
    const query = vi.fn().mockResolvedValue({ rowCount: 0 });
    await deleteRetentionBatch({ query }, rule("auditEvents"), NOW, 10);
    expect(query.mock.calls[0]![0]).toContain("LEFT JOIN organization_retention AS retention");
    expect(query.mock.calls[0]![0]).toMatch(
      /created_at < \(\$1::timestamptz .*retention\.audit_log_days BETWEEN 90 AND 3650 .* ELSE 400 END/,
    );
    expect(query.mock.calls[0]![1]).toEqual([NOW, 10]);
    await deleteRetentionBatch({ query }, rule("usageMeterEvents"), NOW, 10);
    expect(query.mock.calls[1]![0]).not.toContain("organization_retention");
  });

  it("finds orphans by reference, without a cutoff", async () => {
    const query = vi.fn().mockResolvedValue({ rowCount: 0 });
    await deleteRetentionBatch({ query }, rule("orphanedOnboardingEntries"), NOW, 10);
    expect(query.mock.calls[0]![0]).toContain("NOT EXISTS (SELECT 1 FROM deployment_draft");
    expect(query.mock.calls[0]![0]).toContain("LIMIT $1");
    expect(query.mock.calls[0]![1]).toEqual([10]);

    await deleteRetentionBatch({ query }, rule("orphanedBundles"), NOW, 10);
    expect(query.mock.calls[1]![0]).toContain("FROM deployment_release AS r");
    expect(query.mock.calls[1]![0]).toContain("FROM deployment_operation AS o");
    expect(query.mock.calls[1]![1]).toEqual([new Date("2026-11-13T00:00:00.000Z"), 10]);

    await deleteRetentionBatch({ query }, rule("orphanedClickHouseCredentials"), NOW, 10);
    expect(query.mock.calls[2]![0]).toContain("purpose = 'clickhouse-credentials'");
    expect(query.mock.calls[2]![0]).toContain("FROM clickhouse_connection AS c");
  });

  it("drains each rule before the next and reports counts only", async () => {
    // mcp_session takes two full batches and a partial one; every other rule has none.
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rowCount: 2 })
      .mockResolvedValueOnce({ rowCount: 2 })
      .mockResolvedValueOnce({ rowCount: 1 })
      .mockResolvedValue({ rowCount: 0 });
    const deleted = await enforceRetention({ query }, { now: NOW, batchSize: 2 });
    expect(deleted).toMatchObject({ mcpSessions: 5, connectionLinks: 0, auditEvents: 0 });
    expect(Object.keys(deleted)).toHaveLength(RETENTION_RULES.length);
    expect(query).toHaveBeenCalledTimes(3 + RETENTION_RULES.length - 1);
  });

  it("refuses an unbounded batch or a rule it doesn't define", async () => {
    await expect(
      deleteRetentionBatch({ query: vi.fn() }, rule("mcpSessions"), NOW, 0),
    ).rejects.toThrow(RangeError);
    await expect(
      deleteRetentionBatch(
        { query: vi.fn() },
        { name: "x", table: "semantic_draft", where: "true", age: null },
        NOW,
        10,
      ),
    ).rejects.toThrow(RangeError);
  });
});
