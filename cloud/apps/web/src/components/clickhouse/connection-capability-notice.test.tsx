import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ConnectionCapability } from "@hypequery/onboard-engine/connection-capabilities";
import { ConnectionCapabilityNotice } from "./connection-capability-notice";

const capability = (
  id: ConnectionCapability["id"],
  status: ConnectionCapability["status"],
): ConnectionCapability => ({
  id,
  target: `system.${id}`,
  status,
  disabledChecks: [`${id} checks`],
  fix: `GRANT SELECT ON system.${id} TO \`reader\`;`,
});
const render = (capabilities: ConnectionCapability[]) =>
  renderToStaticMarkup(<ConnectionCapabilityNotice capabilities={capabilities} />);

describe("connection capability notices", () => {
  it("renders nothing when every requested grant is available", () => {
    expect(
      render([
        capability("tables", "available"),
        capability("parts", "available"),
        capability("query-log", "not-requested"),
      ]),
    ).toBe("");
  });
  it("renders nothing when grants could not be verified", () => {
    expect(render([capability("tables", "unknown"), capability("parts", "unknown")])).toBe("");
  });
  // The file's first sql-formatter call builds its ClickHouse grammar: about a
  // second alone, past the default 5 s when the whole suite runs in parallel.
  it("shows only missing grants, each with what it disables and a copyable GRANT", () => {
    const html = render([
      capability("parts", "missing"),
      capability("tables", "unknown"),
      capability("columns", "available"),
      capability("query-log", "missing"),
    ]);
    expect(html).toContain("Grant needed for: parts checks.");
    // Laid out and coloured as SQL, so compare the text without markup or line breaks.
    expect(html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ")).toContain(
      "GRANT SELECT ON system.parts",
    );
    expect(html).not.toContain("tables");
    expect(html).not.toContain("columns");
    expect(html).not.toContain("query-log");
    expect(html).not.toContain("query_log");
    expect(html).not.toContain("These checks inspect grants only");
  }, 20_000);
});
