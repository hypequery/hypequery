import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { LicenseSummary } from "@/lib/entitlements/license";
import { LicenseDetails } from "./license-details";

const license = {
  id: "lic_test",
  lastDay: "2027-12-31",
  featuresLastDay: "2028-01-14",
} as const;

function render(status: LicenseSummary["status"] | null) {
  const on = status !== null && status !== "expired";
  return renderToStaticMarkup(
    <LicenseDetails
      plan={on ? "self-hosted:enterprise" : "oss"}
      license={status ? { ...license, status } : null}
      contactUrl="https://example.com/contact"
    />,
  );
}

describe("Settings › Licence", () => {
  it("shows an open-source instance what a licence adds and how to set one", () => {
    const html = render(null);
    expect(html).toContain("open-source edition");
    expect(html).toContain("Audit log");
    expect(html).toContain("Needs a licence");
    expect(html).toContain("HYPEQUERY_EE_LICENSE_KEY");
    expect(html).toContain("Get a licence");
  });

  it.each([
    ["active", "valid through 31 December 2027", true],
    ["ending", "stay on through 14 January 2028", true],
    ["grace", "turn off after 14 January 2028", true],
    ["expired", "enterprise features are off", false],
  ] as const)("says where an %s licence stands", (status, text, on) => {
    const html = render(status);
    expect(html).toContain(text);
    expect(html).toContain("lic_test");
    expect(html.includes("Needs a licence")).toBe(!on);
  });
});
