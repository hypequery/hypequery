import { sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  inserted: [] as unknown[],
}));

vi.mock("@/db", () => ({
  databaseDriver: "node-postgres",
  db: {
    insert: () => ({
      values: async (values: unknown) => {
        mocks.inserted.push(values);
      },
    }),
  },
}));

import {
  auditEventForProject,
  auditEventValues,
  decodeAuditCursor,
  encodeAuditCursor,
  recordAuditEvent,
} from "./store";

const dialect = new PgDialect();

describe("recordAuditEvent", () => {
  beforeEach(() => {
    mocks.inserted.length = 0;
  });

  it("writes one sanitized, org-scoped row", async () => {
    const createdAt = new Date("2026-10-17T10:00:00.000Z");
    await recordAuditEvent({
      organizationId: "org-1",
      projectId: "project-1",
      actor: { type: "user", userId: "user-1" },
      action: "member.role_changed",
      targetType: "member",
      targetId: "member-1",
      metadata: { role: "admin", token: "never" },
      createdAt,
    });
    expect(mocks.inserted).toEqual([
      expect.objectContaining({
        organizationId: "org-1",
        projectId: "project-1",
        actorType: "user",
        actorUserId: "user-1",
        actorCredentialId: null,
        action: "member.role_changed",
        targetType: "member",
        targetId: "member-1",
        metadata: { role: "admin" },
        createdAt,
      }),
    ]);
  });

  it("never attributes a system event to a user", () => {
    const values = auditEventValues({
      organizationId: "org-1",
      actor: { type: "system", userId: "user-1" },
      action: "api_key.revoked",
      targetType: "gateway_credential",
    });
    expect(values.actorUserId).toBeNull();
    expect(values.projectId).toBeNull();
    expect(values.id).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("auditEventForProject", () => {
  it("takes the organization and project from the project row", () => {
    const query = dialect.sqlToQuery(
      auditEventForProject({
        projectId: "project-1",
        actor: { type: "user", userId: "user-1" },
        action: "api_key.created",
        targetType: "deployment_credential",
        targetId: "credential-1",
        metadata: { label: "CI", hashedToken: "never" },
        createdAt: new Date("2026-10-17T10:00:00.000Z"),
      }),
    );
    expect(query.sql).toMatch(/INSERT INTO audit_event/);
    expect(query.sql).toMatch(/SELECT .*p\.organization_id, p\.id/s);
    expect(query.sql).toMatch(/FROM project p\s+WHERE p\.id = /);
    expect(query.params).toContain("project-1");
    expect(query.params).toContain('{"label":"CI"}');
    expect(JSON.stringify(query.params)).not.toContain("never");
  });

  it("can be conditional and merge stored metadata", () => {
    const query = dialect.sqlToQuery(
      auditEventForProject({
        projectId: "project-1",
        actor: { type: "system" },
        action: "api_key.revoked",
        targetType: "gateway_credential",
        onlyIf: sql`EXISTS (SELECT 1)`,
        storedMetadata: sql`jsonb_build_object('label', 'x')`,
      }),
    );
    expect(query.sql).toMatch(/AND EXISTS \(SELECT 1\)/);
    expect(query.sql).toMatch(/COALESCE\(jsonb_build_object\('label', 'x'\), '\{\}'::jsonb\) \|\|/);
  });
});

describe("audit cursors", () => {
  it("round-trip and refuse junk", () => {
    // The database's own text, microseconds kept.
    const cursor = { createdAt: "2026-10-17 10:00:00.123456+00", id: "event-1" };
    expect(decodeAuditCursor(encodeAuditCursor(cursor))).toEqual(cursor);
    expect(
      decodeAuditCursor(
        Buffer.from(JSON.stringify(["2026-10-17'; DROP TABLE x; --", "e"])).toString("base64url"),
      ),
    ).toBeNull();
    expect(decodeAuditCursor("not-a-cursor")).toBeNull();
    expect(decodeAuditCursor(Buffer.from('["nope","x"]').toString("base64url"))).toBeNull();
    expect(decodeAuditCursor(null)).toBeNull();
  });
});
