import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/entitlements/license-public-keys", async () => ({
  LICENSE_PUBLIC_KEYS: [(await import("@/lib/entitlements/license.fixtures")).TEST_PUBLIC_KEY],
}));

import { signLicense } from "@/lib/entitlements/license.fixtures";
import {
  isOrganizationCreator,
  organizationCreatorsNotice,
  parseOrganizationCreators,
} from "./creators";

const KEY = signLicense({ expiresAt: "2027-01-01T00:00:00.000Z" });

function parse(value: string | undefined, environment: Record<string, string> = {}) {
  const errors: string[] = [];
  const creators = parseOrganizationCreators(
    { HYPEQUERY_EE_LICENSE_KEY: KEY, HYPEQUERY_ALLOWED_ORG_CREATORS: value, ...environment },
    errors,
  );
  return { creators, errors };
}

beforeEach(() => void vi.useFakeTimers({ now: new Date("2026-06-01T00:00:00.000Z") }));
afterEach(() => void vi.useRealTimers());

describe("HYPEQUERY_ALLOWED_ORG_CREATORS", () => {
  it.each([undefined, "", "  "])(
    "limits nobody when unset (%j), with or without a key",
    (value) => {
      expect(parse(value)).toEqual({ creators: null, errors: [] });
      expect(parse(value, { HYPEQUERY_EE_LICENSE_KEY: "" })).toEqual({
        creators: null,
        errors: [],
      });
    },
  );

  it("reads addresses in any case, without repeats", () => {
    expect(parse(" Ada@Example.com, bob@example.com,ada@example.com,")).toEqual({
      creators: ["ada@example.com", "bob@example.com"],
      errors: [],
    });
  });

  it("reads none as nobody", () => {
    expect(parse("None")).toEqual({ creators: [], errors: [] });
  });

  it.each([",", "ada", "*", "@example.com", "none,ada@example.com", "ada@example.com bob@b.com"])(
    "refuses %j rather than guess",
    (value) => {
      expect(parse(value).errors).toEqual([expect.stringContaining("must list email addresses")]);
    },
  );

  it.each([
    ["in force", "2026-06-01"],
    ["in its grace period", "2027-01-05"],
    ["long ended", "2030-01-01"],
  ])("keeps the same limit with a licence %s", (_, today) => {
    vi.setSystemTime(new Date(`${today}T00:00:00.000Z`));
    expect(parse("ada@example.com")).toEqual({ creators: ["ada@example.com"], errors: [] });
  });

  it("stops the boot without a licence key, saying both ways out", () => {
    const { errors } = parse("ada@example.com", { HYPEQUERY_EE_LICENSE_KEY: "" });
    expect(errors).toEqual([expect.stringMatching(/HYPEQUERY_EE_LICENSE_KEY.*unset it/)]);
  });

  it("is refused in our hosted deployment", () => {
    const { creators, errors } = parse("none", { HYPEQUERY_CLOUD_REGION: "eu" });
    expect(creators).toBeNull();
    expect(errors).toEqual([expect.stringContaining("for self-hosted instances")]);
  });
});

describe("who the list lets through", () => {
  const verified = (email: string) => ({ email, emailVerified: true });

  it("compares addresses in any case", () => {
    expect(isOrganizationCreator(["ada@example.com"], verified("ADA@example.com"))).toBe(true);
    expect(isOrganizationCreator(["ada@example.com"], verified("eve@example.com"))).toBe(false);
  });

  it("lets nobody through an empty list", () => {
    expect(isOrganizationCreator([], verified("ada@example.com"))).toBe(false);
  });

  it("refuses a listed address nobody proved", () => {
    const user = { email: "ada@example.com", emailVerified: false };
    expect(isOrganizationCreator(["ada@example.com"], user)).toBe(false);
  });
});

describe("the start-up notice", () => {
  it("says how to create one when nobody can", () => {
    expect(organizationCreatorsNotice([], { mail: true })).toContain("HYPEQUERY_INIT_*");
  });

  it("counts the addresses without printing them, and warns when none can be verified by mail", () => {
    const creators = ["ada@example.com"];
    const notice = organizationCreatorsNotice(creators, { mail: true });
    expect(notice).toContain("Only 1 listed address can");
    expect(notice).not.toContain("ada@");
    expect(notice).not.toContain("no mail");
    expect(organizationCreatorsNotice(creators, { mail: false })).toContain("no mail");
  });
});
