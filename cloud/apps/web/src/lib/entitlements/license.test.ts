import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

import { instancePlan } from "./instance-plan";
import { licenseNotice, licenseProblem, licenseStatus } from "./license";
import { signLicense } from "./license.fixtures";
import { endOfDay, issueLicenseKey } from "../../../scripts/license-key.mjs";

vi.mock("./license-public-keys", async () => ({
  LICENSE_PUBLIC_KEYS: [(await import("./license.fixtures")).TEST_PUBLIC_KEY],
}));

const withKey = (key: string) => ({ HYPEQUERY_EE_LICENSE_KEY: key });
const until2027 = signLicense({ expiresAt: "2028-01-01T00:00:00.000Z" });

describe("a licence key", () => {
  it("is accepted as issued, and names the customer", () => {
    expect(licenseStatus(withKey(` ${signLicense()} `))).toMatchObject({
      status: "active",
      license: { id: "lic_test", customer: "Acme", plan: "self-hosted:enterprise" },
    });
    expect(licenseStatus({})).toEqual({ status: "none" });
    expect(licenseStatus(withKey("  "))).toEqual({ status: "none" });
  });

  it("is refused when anyone else signed it, or anything in it changed", () => {
    const [signed, signature] = until2027.split(".") as [string, string];
    const longer = Buffer.from(
      Buffer.from(signed.slice("hq_ee_".length), "base64url").toString().replace("2028", "2999"),
    ).toString("base64url");
    const forged = [
      "hq_ee_example",
      signed,
      `${signed}.`,
      `hq_ee_${longer}.${signature}`,
      `${until2027}.x`,
      until2027.replace("hq_ee_", "hq_pro_"),
      until2027.slice(0, -4),
      signLicense({ privateKey: generateKeyPairSync("ed25519").privateKey }),
    ];
    for (const key of forged) {
      expect(licenseStatus(withKey(key)), key).toEqual({ status: "invalid" });
      expect(instancePlan(withKey(key)), key).toBe("oss");
      expect(licenseProblem(withKey(key)), key).toMatch(/not a licence key we issued/);
    }
  });

  it("ends on its date while the instance is running, and that isn't a boot problem", () => {
    const environment = withKey(until2027);
    expect(instancePlan(environment, new Date("2027-12-31T23:59:59.999Z"))).toBe(
      "self-hosted:enterprise",
    );
    expect(instancePlan(environment, new Date("2028-01-01T00:00:00.000Z"))).toBe("oss");
    const lapsed = withKey(signLicense({ expiresAt: "2020-01-01T00:00:00.000Z" }));
    expect(licenseProblem(lapsed)).toBeNull();
  });

  it("tells the operator its last day, never the key", () => {
    const environment = withKey(until2027);
    const active = licenseNotice(environment, new Date("2027-06-01T00:00:00.000Z"));
    expect(active).toBe("Enterprise licence lic_test (Acme) is valid through 2027-12-31.");
    const ended = licenseNotice(environment, new Date("2028-06-01T00:00:00.000Z"));
    expect(ended).toContain("ended on 2027-12-31: enterprise features are off");
    expect(`${active}${ended}`).not.toContain(until2027);
    expect(licenseNotice({})).toBeNull();
  });
});

describe("issuing a licence", () => {
  const { privateKey } = generateKeyPairSync("ed25519");

  it("runs through the whole of its last day", () => {
    expect(endOfDay("2027-12-31").toISOString()).toBe("2028-01-01T00:00:00.000Z");
    for (const day of ["2027-02-30", "31/12/2027", "", undefined]) {
      expect(() => endOfDay(day)).toThrow(/YYYY-MM-DD/);
    }
  });

  it("refuses a licence with no customer or already over", () => {
    const expiresAt = new Date("2028-01-01T00:00:00.000Z");
    expect(() => issueLicenseKey({ privateKey, customer: " ", expiresAt })).toThrow(/customer/);
    expect(() =>
      issueLicenseKey({ privateKey, customer: "Acme", expiresAt: new Date("2020-01-01") }),
    ).toThrow(/already have ended/);
  });
});
