import { describe, expect, it } from "vitest";

import {
  checkDiscoveryDomains,
  customerAppListingFieldsSchema,
  comparableDisplayName,
  emailDomain,
  listingConflictIssues,
  normalizeDiscoveryDomain,
} from "./listing";

describe("discovery domains", () => {
  it("lowercases and trims, and drops a leading @ and a final dot", () => {
    expect(normalizeDiscoveryDomain("  @Northwind.COM. ")).toEqual({
      ok: true,
      domain: "northwind.com",
    });
  });

  it("refuses public webmail and hypequery's own domains", () => {
    for (const domain of ["gmail.com", "Outlook.com", "proton.me", "hypequery.app"]) {
      expect(normalizeDiscoveryDomain(domain)).toEqual({ ok: false, reason: "public" });
    }
  });

  it("refuses what isn't a hostname", () => {
    for (const domain of [
      "northwind",
      "*.northwind.com",
      "https://northwind.com",
      "a b.com",
      "1.2.3.4",
      "",
    ]) {
      expect(normalizeDiscoveryDomain(domain).ok).toBe(false);
    }
  });

  it("de-duplicates, and reports every bad domain", () => {
    expect(checkDiscoveryDomains(["Northwind.com", "northwind.com", "contoso.co.uk"])).toEqual({
      ok: true,
      domains: ["northwind.com", "contoso.co.uk"],
    });
    expect(checkDiscoveryDomains(["gmail.com", "nope"])).toEqual({
      ok: false,
      issues: [
        { domain: "gmail.com", reason: "public" },
        { domain: "nope", reason: "invalid" },
      ],
    });
  });

  it("reads an email's domain", () => {
    expect(emailDomain(" Ann@Northwind.com ")).toBe("northwind.com");
    expect(emailDomain("not-an-email")).toBeNull();
    expect(emailDomain("@northwind.com")).toBeNull();
  });

  it("needs a display name of three to eighty characters and at most twenty domains", () => {
    const base = { enabled: true, discoveryDomains: [], expectedRevision: 0 };
    expect(customerAppListingFieldsSchema.safeParse({ ...base, displayName: "Ac" }).success).toBe(
      false,
    );
    expect(customerAppListingFieldsSchema.safeParse({ ...base, displayName: "Acme" }).success).toBe(
      true,
    );
    expect(
      customerAppListingFieldsSchema.safeParse({
        ...base,
        displayName: "Acme",
        discoveryDomains: Array.from({ length: 21 }, (_, index) => `d${index}.com`),
      }).success,
    ).toBe(false);
  });
});

describe("a listing another company's listing conflicts with", () => {
  it("compares display names without case or spacing", () => {
    expect(comparableDisplayName("  Acme   ANALYTICS ")).toBe("acme analytics");
    expect(comparableDisplayName("Acme\tAnalytics")).toBe(comparableDisplayName("acme analytics"));
  });

  it("says which field is taken, one issue per domain, naming no other company", () => {
    const issues = listingConflictIssues({ displayName: true, domains: ["northwind.com"] });
    expect(issues.map((issue) => issue.path)).toEqual(["displayName", "discoveryDomains"]);
    expect(issues[1]!.message).toContain("northwind.com");
    expect(listingConflictIssues({ displayName: false, domains: [] })).toEqual([]);
  });
});
