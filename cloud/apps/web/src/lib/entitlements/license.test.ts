import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

import { instancePlan } from "./instance-plan";
import { licenseNotice, licenseProblem, licenseStatus, licenseSummary } from "./license";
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

  it("keeps its features for 14 days after its date, then ends while the instance runs", () => {
    const environment = withKey(until2027);
    const at = (now: string) => ({
      status: licenseStatus(environment, new Date(now)).status,
      plan: instancePlan(environment, new Date(now)),
    });
    const plan = "self-hosted:enterprise";
    expect(at("2027-12-31T23:59:59.999Z")).toEqual({ status: "active", plan });
    expect(at("2028-01-01T00:00:00.000Z")).toEqual({ status: "grace", plan });
    expect(at("2028-01-14T23:59:59.999Z")).toEqual({ status: "grace", plan });
    expect(at("2028-01-15T00:00:00.000Z")).toEqual({ status: "expired", plan: "oss" });
  });

  it("doesn't stop the boot once it has ended", () => {
    const lapsed = withKey(signLicense({ expiresAt: "2020-01-01T00:00:00.000Z" }));
    expect(licenseProblem(lapsed)).toBeNull();
  });

  it("tells the operator its last day at every stage, never the key", () => {
    const environment = withKey(until2027);
    const notice = (now: string) => licenseNotice(environment, new Date(now));
    expect(notice("2027-06-01T00:00:00.000Z")).toBe(
      "Enterprise licence lic_test (Acme) is valid through 2027-12-31.",
    );
    expect(notice("2027-12-20T00:00:00.000Z")).toContain("valid through 2027-12-31: renew it soon");
    expect(notice("2028-01-05T00:00:00.000Z")).toContain("turn off after 2028-01-14");
    expect(notice("2028-06-01T00:00:00.000Z")).toContain(
      "ended on 2027-12-31: enterprise features are off",
    );
    for (const now of ["2027-06-01", "2027-12-20", "2028-01-05", "2028-06-01"]) {
      expect(notice(now)).not.toContain(until2027);
    }
    expect(licenseNotice({})).toBeNull();
  });

  it("is summed up for the app without the customer's name, and warns from 30 days out", () => {
    const summary = (now: string) => licenseSummary(withKey(until2027), new Date(now));
    expect(summary("2027-12-01T23:59:59.999Z")).toEqual({
      status: "active",
      id: "lic_test",
      lastDay: "2027-12-31",
      featuresLastDay: "2028-01-14",
    });
    expect(summary("2027-12-02T00:00:00.000Z")?.status).toBe("ending");
    expect(summary("2028-01-01T00:00:00.000Z")?.status).toBe("grace");
    expect(summary("2028-01-15T00:00:00.000Z")?.status).toBe("expired");
    expect(licenseSummary({})).toBeNull();
    expect(licenseSummary(withKey("hq_ee_example"))).toBeNull();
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
