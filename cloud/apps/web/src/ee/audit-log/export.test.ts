import { describe, expect, it, vi } from "vitest";

vi.mock("@/db", () => ({ db: {}, databaseDriver: "node-postgres" }));

import type { AuditEventView } from "@/lib/audit/store";

import {
  AUDIT_CSV_COLUMNS,
  auditCsvRow,
  auditExportFilename,
  auditExportLines,
  auditJsonLine,
  csvField,
} from "./export";

const event: AuditEventView = {
  id: "event-1",
  projectId: "project-1",
  actorType: "user",
  actorUserId: "user-1",
  actorName: "Ada Admin",
  actorEmail: "ada@example.com",
  actorCredentialId: null,
  action: "api_key.created",
  targetType: "gateway_credential",
  targetId: "credential-1",
  metadata: { kind: "server", label: 'Billing, "prod"' },
  createdAt: "2026-12-01T09:30:00.000Z",
};

async function collect(lines: AsyncGenerator<string>) {
  const out: string[] = [];
  for await (const line of lines) out.push(line);
  return out;
}

describe("the audit log export", () => {
  it("quotes what CSV needs quoted and defuses spreadsheet formulas", () => {
    expect(csvField("plain")).toBe("plain");
    expect(csvField(null)).toBe("");
    expect(csvField('a "b", c')).toBe('"a ""b"", c"');
    expect(csvField("two\nlines")).toBe('"two\nlines"');
    expect(csvField('=HYPERLINK("https://evil.example")')).toBe(
      '"\'=HYPERLINK(""https://evil.example"")"',
    );
    for (const start of ["+1", "-1", "@sum", "\tx"]) expect(csvField(start)).toBe(`'${start}`);
  });

  it("writes one row per event under the header, with the metadata as JSON", () => {
    const row = auditCsvRow(event);
    expect(row.startsWith("2026-12-01T09:30:00.000Z,Ada Admin,user,ada@example.com,")).toBe(true);
    expect(row).toContain(
      "api_key.created,Created a key,gateway_credential,credential-1,project-1,",
    );
    expect(row.endsWith('"{""kind"":""server"",""label"":""Billing, \\""prod\\""""}"')).toBe(true);
    expect(JSON.parse(auditJsonLine(event))).toEqual(event);
  });

  it("reads every page in order and stops at the last", async () => {
    const second = { ...event, id: "event-2" };
    const read = vi
      .fn()
      .mockResolvedValueOnce({ events: [event], nextCursor: "next" })
      .mockResolvedValueOnce({ events: [second], nextCursor: null });
    const csv = await collect(auditExportLines("csv", read));
    expect(csv[0]).toBe(`${AUDIT_CSV_COLUMNS.join(",")}\r\n`);
    expect(csv).toHaveLength(3);
    expect(csv.every((line) => line.endsWith("\r\n"))).toBe(true);
    expect(read.mock.calls).toEqual([[null], ["next"]]);

    const empty = await collect(
      auditExportLines("ndjson", async () => ({ events: [], nextCursor: null })),
    );
    expect(empty).toEqual([]);
  });

  it("names the file by day and format", () => {
    expect(auditExportFilename("ndjson", new Date("2026-12-12T23:59:00.000Z"))).toBe(
      "audit-log-2026-12-12.ndjson",
    );
  });
});
