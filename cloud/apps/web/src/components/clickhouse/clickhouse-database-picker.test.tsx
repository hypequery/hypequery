import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ClickHouseDatabasePicker } from "./clickhouse-database-picker";

const databases = [
  { name: "analytics", tables: 12 },
  { name: "crm", tables: 1 },
  { name: "default", tables: 0 },
];

function render(props: Partial<Parameters<typeof ClickHouseDatabasePicker>[0]> = {}) {
  return renderToStaticMarkup(
    <ClickHouseDatabasePicker
      databases={databases}
      selection={{ database: "analytics", databases: ["analytics", "crm"] }}
      onChange={() => {}}
      {...props}
    />,
  );
}

describe("ClickHouseDatabasePicker", () => {
  it("lists every database with its table count and marks the default", () => {
    const html = render();
    expect(html).toContain("12 tables");
    expect(html).toContain("1 table<");
    expect(html).toContain("0 tables");
    expect(html.match(/>Default</g)).toHaveLength(1);
    expect(html).toContain("Make default");
    expect(html).toContain("2 databases, 13 tables");
    expect(html.match(/checked=""/g)).toHaveLength(2);
  });

  it("asks for a choice when nothing is chosen", () => {
    const html = render({ selection: { database: "", databases: [] } });
    expect(html).toContain("Choose at least one database.");
    expect(html).not.toContain('checked=""');
  });

  it("keeps a saved database the user can no longer see, and explains a failed listing", () => {
    const html = render({
      databases: [],
      selection: { database: "events", databases: ["events"] },
      error: "Not enough privileges.",
    });
    expect(html).toContain("events");
    expect(html).toContain("not listed for this user");
    expect(html).toContain("Couldn&#x27;t list databases: Not enough privileges.");
  });
});
