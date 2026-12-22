import { describe, expect, it } from "vitest";

import {
  canInviteEmail,
  mergeOrganizationAccessPolicy,
  parseOrganizationAccessPolicy,
} from "./access-policy";

describe("organization access policy", () => {
  it("defaults safely when metadata is missing or malformed", () => {
    expect(parseOrganizationAccessPolicy(null)).toEqual({
      inviteMode: "any-email",
      approvedDomains: [],
    });
    expect(parseOrganizationAccessPolicy("{")).toEqual({
      inviteMode: "any-email",
      approvedDomains: [],
    });
  });

  it("normalizes and deduplicates approved domains", () => {
    expect(
      parseOrganizationAccessPolicy({
        accessPolicy: {
          inviteMode: "approved-domains",
          approvedDomains: ["@Example.COM", "example.com", " other.dev. "],
        },
      }),
    ).toEqual({
      inviteMode: "approved-domains",
      approvedDomains: ["example.com", "other.dev"],
    });
  });

  it("enforces approved email domains", () => {
    const policy = {
      inviteMode: "approved-domains" as const,
      approvedDomains: ["example.com"],
    };
    expect(canInviteEmail("person@example.com", policy)).toBe(true);
    expect(canInviteEmail("person@elsewhere.dev", policy)).toBe(false);
  });

  it("preserves unrelated organization metadata", () => {
    expect(
      mergeOrganizationAccessPolicy(
        { plan: "beta" },
        {
          inviteMode: "approved-domains",
          approvedDomains: ["example.com"],
        },
      ),
    ).toEqual({
      plan: "beta",
      accessPolicy: {
        inviteMode: "approved-domains",
        approvedDomains: ["example.com"],
      },
    });
  });
});
