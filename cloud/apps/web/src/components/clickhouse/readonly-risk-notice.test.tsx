import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { parseAccessProfile, readonlyAccessReport } from "@hypequery/onboard-engine/access-profile";
import { readonlyRisksFor } from "./clickhouse-connection-form";
import { ReadonlyRiskNotice } from "./readonly-risk-notice";

// A readonly = 1 user with ClickHouse 26.9's default profile.
const access = readonlyAccessReport(
  parseAccessProfile("1\tfalse\tfalse\t0\tthrow\t4\t0\t0\t0\tthrow")!,
  "reader",
);

describe("ReadonlyRiskNotice", () => {
  it("lists each missing protection, both fixes, and the profile SQL", () => {
    const html = renderToStaticMarkup(<ReadonlyRiskNotice access={access} />);

    for (const risk of access.risks) expect(html).toContain(risk.title);
    expect(html).toContain("readonly = 2");
    // The SQL block is split into coloured spans; compare its text.
    expect(html.replace(/<[^>]+>/g, "")).toContain("CREATE SETTINGS PROFILE hypequery_cloud");
  });

  // A warning, not a gate: nothing to tick before continuing.
  it("asks for no acknowledgement", () => {
    const html = renderToStaticMarkup(<ReadonlyRiskNotice access={access} />);

    expect(html).toContain("you can continue");
    expect(html).not.toContain("<input");
  });
});

const tested = {
  status: "success" as const,
  signature: "s",
  testedSelection: "",
  databases: [],
  currentDatabase: null,
};

describe("readonlyRisksFor", () => {
  it("warns only for a tested user with risks", () => {
    expect(readonlyRisksFor({ ...tested, access })).toBe(access);
    expect(
      readonlyRisksFor({
        ...tested,
        access: { readonly: 2, risks: [], profileFix: null },
      }),
    ).toBeNull();
    expect(readonlyRisksFor(tested)).toBeNull();
    expect(readonlyRisksFor({ status: "testing", signature: "s" })).toBeNull();
  });
});
