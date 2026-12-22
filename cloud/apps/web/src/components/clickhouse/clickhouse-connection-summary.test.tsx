import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { parseAccessProfile, readonlyAccessReport } from "@hypequery/onboard-engine/access-profile";
import { ClickHouseConnectionSummary } from "./clickhouse-connection-summary";

const connection = {
  host: "https://example.clickhouse.cloud:8443",
  database: "analytics",
  databases: ["analytics"],
  username: "reader",
  verifiedAt: "2026-09-29T12:00:00.000Z",
};

function render(
  access?: ReturnType<typeof readonlyAccessReport> | null,
  saved: typeof connection = connection,
) {
  return renderToStaticMarkup(
    <ClickHouseConnectionSummary
      connection={saved}
      access={access}
      advancing={false}
      onReplace={() => {}}
      onContinue={() => {}}
    />,
  );
}

describe("ClickHouseConnectionSummary", () => {
  // Connections saved before setup warned about readonly = 1 get the warning here.
  it("warns about a saved readonly = 1 user that leaves protections out", () => {
    const access = readonlyAccessReport(
      parseAccessProfile("1\tfalse\tfalse\t0\tthrow\t4\t0\t0\t0\tthrow")!,
      "reader",
    );

    const html = render(access);

    expect(html).toContain("readonly = 1");
    for (const risk of access.risks) expect(html).toContain(risk.title);
  });

  it("shows no warning without risks, or before the check returns", () => {
    expect(render({ readonly: 2, risks: [], profileFix: null })).not.toContain("readonly = 1");
    expect(render(null)).not.toContain("readonly = 1");
    expect(render()).not.toContain("readonly = 1");
  });

  it("shows the default database and the others", () => {
    const html = render(null, { ...connection, databases: ["analytics", "crm", "billing"] });

    expect(html).toContain("Default database");
    expect(html).toContain("analytics");
    expect(html).toContain("Other databases");
    expect(html).toContain("crm, billing");
  });

  it("lists no other databases for a single-database connection", () => {
    expect(render()).not.toContain("Other databases");
  });
});
