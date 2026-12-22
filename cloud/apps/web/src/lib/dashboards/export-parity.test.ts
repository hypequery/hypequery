import { rowsToCsv } from "@hypequery/embed/internal/ui";
import { describe, expect, it } from "vitest";
import { exportStream, type ExportRow } from "./export-stream";

/**
 * A chart's own CSV (the SDK, in the browser) and the server's streamed CSV
 * are written by one encoder; the same rows make the same file.
 */
describe("CSV parity with the SDK", () => {
  it("writes the same records for the same rows", async () => {
    const rows: ExportRow[] = [
      { region: "EU", revenue: 1234.5, delta: "-12.5", code: "00123", note: 'say "hi", ok' },
      { region: "=HYPERLINK()", revenue: -2, delta: "+3", code: "1e6", note: "two\nlines" },
      { region: null, revenue: 10n ** 20n, delta: true, code: { a: [1] }, note: "Café" },
    ];
    const labels = { region: "Region", revenue: "Revenue (€)" };
    const columns = Object.keys(rows[0]!).map((field) => ({
      field,
      label: labels[field as keyof typeof labels] ?? field,
    }));
    const server = exportStream({
      format: "csv",
      columns,
      fetchPage: async (offset, limit) => ({ rows: rows.slice(offset, offset + limit) }),
    });
    const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(
      await new Response(server.stream).arrayBuffer(),
    );
    // The server's file carries a byte-order mark and ends each record; the SDK adds the mark on download.
    expect(text).toBe(`﻿${rowsToCsv(rows, labels)}\r\n`);
  });
});
