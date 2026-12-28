import { readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

import { signLicense } from "@/lib/entitlements/license.fixtures";
import { SELF_HOSTED_PLANS } from "@/lib/entitlements/plans";
import { OIDC_PROVIDER_ID, SOCIAL_PROVIDERS } from "@/lib/sign-in/config";
import {
  ACTIVITY_FIELDS,
  ASSISTANT_CLIENTS,
  COUNT_BUCKETS,
  countBucket,
  DEFAULT_TELEMETRY_URL,
  MAIL_SETTINGS,
  sendTelemetry,
  telemetryNotice,
  telemetryPayload,
  telemetrySettingProblems,
  telemetrySettings,
  TOTAL_FIELDS,
  type InstanceCounts,
  type InstanceSettings,
  type TelemetryStore,
} from "./telemetry";
import contract from "./telemetry-contract.json";

vi.mock("@/lib/entitlements/license-public-keys", async () => ({
  LICENSE_PUBLIC_KEYS: [(await import("@/lib/entitlements/license.fixtures")).TEST_PUBLIC_KEY],
}));

const production = { NODE_ENV: "production" };
const now = new Date("2026-12-12T10:00:00.000Z");

const counts: InstanceCounts = {
  totals: { organizations: 1, users: 4, projects: 3, connectedProjects: 2, publishedProjects: 1 },
  last12h: {
    gatewayRequests: 180,
    tenantRequests: 120,
    endUserRequests: 0,
    mcpRequests: 7,
    chatTurns: 12,
    embedChatTurns: 0,
    tenants: 9,
  },
  last7d: {
    gatewayRequests: 15_200,
    tenantRequests: 9_000,
    endUserRequests: 0,
    mcpRequests: 64,
    chatTurns: 210,
    embedChatTurns: 0,
    tenants: 31,
  },
};
const settings: InstanceSettings = {
  assistant: "anthropic-api",
  signIn: ["password", "oidc"],
  mail: "smtp",
  privateClickHouse: true,
};
const store: TelemetryStore = {
  instanceId: async () => "5f0d7d0e-6f0b-4f43-9f43-3d1c5a1d8f10",
  counts: async () => counts,
};

describe("instance telemetry settings", () => {
  it("is on for a production self-hosted instance and off when the operator says so", () => {
    expect(telemetrySettings(production)).toEqual({
      enabled: true,
      url: DEFAULT_TELEMETRY_URL,
      plan: "oss",
      licensed: false,
      optOutIgnored: false,
    });
    expect(telemetrySettings({ ...production, TELEMETRY_ENABLED: "false" })).toEqual({
      enabled: false,
      reason: "opted-out",
    });
  });

  it("is never on in our hosted deployment or outside production", () => {
    expect(telemetrySettings({ ...production, HYPEQUERY_CLOUD_REGION: "eu" })).toEqual({
      enabled: false,
      reason: "hosted",
    });
    expect(telemetrySettings({ NODE_ENV: "development" })).toEqual({
      enabled: false,
      reason: "not-production",
    });
    expect(telemetrySettings({ NODE_ENV: "test" }).enabled).toBe(false);
  });

  it("stays on for a licensed instance, and says the opt-out was ignored", () => {
    const key = signLicense();
    const licensed = {
      ...production,
      HYPEQUERY_EE_LICENSE_KEY: key,
      TELEMETRY_ENABLED: "false",
    };
    const result = telemetrySettings(licensed);
    expect(result).toMatchObject({
      enabled: true,
      plan: "self-hosted:enterprise",
      optOutIgnored: true,
    });
    expect(telemetryNotice(result)).toContain("TELEMETRY_ENABLED=false is ignored");
    expect(telemetryNotice(result)).not.toContain(key);
  });

  it("goes off for a licence that allows it, before and after it ends", () => {
    for (const expiresAt of ["2999-01-01T00:00:00.000Z", "2020-01-01T00:00:00.000Z"]) {
      const environment = {
        ...production,
        HYPEQUERY_EE_LICENSE_KEY: signLicense({ expiresAt, telemetryOptional: true }),
      };
      expect(telemetrySettings(environment).enabled).toBe(true);
      expect(telemetrySettings({ ...environment, TELEMETRY_ENABLED: "false" })).toEqual({
        enabled: false,
        reason: "opted-out",
      });
    }
  });

  it("stays on after a licence has ended, for as long as its key is set", () => {
    const result = telemetrySettings({
      ...production,
      HYPEQUERY_EE_LICENSE_KEY: signLicense({ expiresAt: "2020-01-01T00:00:00.000Z" }),
      TELEMETRY_ENABLED: "false",
    });
    expect(result).toMatchObject({ enabled: true, plan: "oss", optOutIgnored: true });
    expect(telemetryNotice(result)).toContain("TELEMETRY_ENABLED=false is ignored");
  });

  it("tells the operator where reports go and how to stop them", () => {
    const notice = telemetryNotice(
      telemetrySettings({ ...production, HYPEQUERY_TELEMETRY_URL: "https://t.example/v1/in?k=1" }),
    );
    expect(notice).toContain("https://t.example ");
    expect(notice).toContain("TELEMETRY_ENABLED=false turns it off");
    expect(telemetryNotice({ enabled: false, reason: "opted-out" })).toBe(
      "Instance telemetry is off (TELEMETRY_ENABLED=false).",
    );
  });

  it("refuses a switch or an address it can't read", () => {
    expect(telemetrySettingProblems({ TELEMETRY_ENABLED: "no" })).toEqual([
      'TELEMETRY_ENABLED must be "true" or "false".',
    ]);
    expect(telemetrySettingProblems({ HYPEQUERY_TELEMETRY_URL: "telemetry.example" })).toEqual([
      "HYPEQUERY_TELEMETRY_URL must be an http or https URL.",
    ]);
    expect(
      telemetrySettingProblems({ TELEMETRY_ENABLED: "false", HYPEQUERY_TELEMETRY_URL: "" }),
    ).toEqual([]);
  });
});

describe("the telemetry payload", () => {
  it("puts every count in a range", () => {
    expect(
      [0, 1, 2, 5, 6, 20, 21, 100, 101, 1_000, 1_001, 100_000, 100_001].map(countBucket),
    ).toEqual([
      "0",
      "1",
      "2-5",
      "2-5",
      "6-20",
      "6-20",
      "21-100",
      "21-100",
      "101-1000",
      "101-1000",
      "1001-10000",
      "10001-100000",
      "100001+",
    ]);
    expect(countBucket(Number.NaN)).toBe("0");
  });

  // Operators are told exactly this in docs/self-hosting/telemetry.md. A new
  // field is a change to that page, to telemetry-contract.json and to the
  // website's receiver, in the same commit.
  it("is exactly what the docs list", () => {
    const environment = {
      ...production,
      HYPEQUERY_VERSION: "1.4.0",
      BETTER_AUTH_URL: "https://analytics.acme.example",
      HYPEQUERY_CUSTOMER_DOMAIN: "data.acme.example",
      DATABASE_URL: "postgres://hypequery:secret@postgres:5432/hypequery",
      ANTHROPIC_API_KEY: "sk-ant-example",
    };
    const payload = telemetryPayload({
      instanceId: "5f0d7d0e-6f0b-4f43-9f43-3d1c5a1d8f10",
      now,
      environment,
      plan: "oss",
      counts,
      settings,
    });
    expect(payload).toEqual(contract.example);
    const sent = JSON.stringify(payload);
    for (const secret of ["acme", "secret", "sk-ant", "postgres"])
      expect(sent).not.toContain(secret);
  });

  it("sends only the values in the contract the receiver is tested against", () => {
    expect(contract.values).toEqual({
      plan: SELF_HOSTED_PLANS,
      counts: COUNT_BUCKETS,
      totals: TOTAL_FIELDS,
      activity: ACTIVITY_FIELDS,
      assistant: ASSISTANT_CLIENTS,
      signIn: ["password", ...SOCIAL_PROVIDERS, OIDC_PROVIDER_ID],
      mail: MAIL_SETTINGS,
    });
  });

  it("has every field, bucket and address on the operators' docs page", () => {
    const page = readFileSync(
      new URL("../../../../../docs/self-hosting/telemetry.md", import.meta.url),
      "utf8",
    );
    const payload = telemetryPayload({
      instanceId: "id",
      now,
      environment: { ...production, HYPEQUERY_EE_LICENSE_KEY: signLicense() },
      plan: "self-hosted:enterprise",
      counts,
      settings,
    });
    const fields = [
      ...Object.keys(payload),
      ...Object.keys(payload.totals),
      ...ACTIVITY_FIELDS,
      ...Object.keys(payload.settings),
    ];
    // In the example as a JSON key, or in the table in backticks.
    for (const field of fields) {
      expect(
        [`"${field}"`, `\`${field}\``, `\`settings.${field}\``].some((form) => page.includes(form)),
        field,
      ).toBe(true);
    }
    for (const bucket of COUNT_BUCKETS) expect(page, bucket).toContain(`\`${bucket}\``);
    expect(page).toContain(DEFAULT_TELEMETRY_URL);
    expect(page).toContain("TELEMETRY_ENABLED=false");
  });

  it("carries the licence's id, never the key, and only when there is a licence", () => {
    const key = signLicense({ id: "lic_acme" });
    const base = { instanceId: "id", now, counts, settings };
    const licensed = telemetryPayload({
      ...base,
      environment: { ...production, HYPEQUERY_EE_LICENSE_KEY: key },
      plan: "self-hosted:enterprise",
    });
    expect(licensed.licenseId).toBe("lic_acme");
    expect(JSON.stringify(licensed)).not.toContain(key);
    expect(JSON.stringify(licensed)).not.toContain("Acme");
    expect(telemetryPayload({ ...base, environment: production, plan: "oss" })).not.toHaveProperty(
      "licenseId",
    );
  });

  it("is not activated until a tenant or an end user is served", () => {
    const quiet = { ...counts.last7d, tenantRequests: 0, endUserRequests: 0 };
    const base = { instanceId: "id", now, environment: production, plan: "oss" as const, settings };
    expect(telemetryPayload({ ...base, counts: { ...counts, last7d: quiet } }).activated).toBe(
      false,
    );
    expect(
      telemetryPayload({ ...base, counts: { ...counts, last7d: { ...quiet, endUserRequests: 1 } } })
        .activated,
    ).toBe(true);
    expect(telemetryPayload({ ...base, counts }).version).toBe("dev");
  });
});

describe("sending telemetry", () => {
  const dependencies = (fetch: typeof globalThis.fetch) => ({
    store,
    settings: () => settings,
    fetch,
    now: () => now,
  });

  it("posts one JSON report and follows no redirect", async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 202 }));
    await expect(sendTelemetry(production, dependencies(fetch))).resolves.toEqual({ sent: true });
    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(DEFAULT_TELEMETRY_URL);
    expect(init).toMatchObject({ method: "POST", redirect: "error" });
    expect(JSON.parse(String(init.body))).toMatchObject({ schema: 1, plan: "oss" });
  });

  it("sends nothing, and reads nothing, when it is off", async () => {
    const fetch = vi.fn();
    const untouched: TelemetryStore = { instanceId: vi.fn(), counts: vi.fn() };
    await expect(
      sendTelemetry(
        { ...production, TELEMETRY_ENABLED: "false" },
        { store: untouched, settings: () => settings, fetch },
      ),
    ).resolves.toEqual({ sent: false });
    expect(fetch).not.toHaveBeenCalled();
    expect(untouched.instanceId).not.toHaveBeenCalled();
    expect(untouched.counts).not.toHaveBeenCalled();
  });

  it("drops a report it can't deliver", async () => {
    const offline = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    await expect(sendTelemetry(production, dependencies(offline))).resolves.toEqual({
      sent: false,
    });
    const refused = vi.fn(async () => new Response(null, { status: 503 }));
    await expect(sendTelemetry(production, dependencies(refused))).resolves.toEqual({
      sent: false,
    });
  });
});
