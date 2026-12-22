import { describe, expect, it } from "vitest";
import {
  ACCESS_REFUSAL_CODES,
  CALLER_RESPONSES,
  LIMIT_REFUSAL_CODES,
  REFUSAL_REASONS,
  isAccessRefusalCode,
  refusalDocsUrl,
  refusalReasonFor,
  tenantResolutionRefusal,
} from "./access-refusals";
import { REQUEST_LOG_OUTCOME_CATEGORIES } from "./outcome";

describe("access refusal reasons", () => {
  it("explains every code, with a closed outcome, a caller response and a docs URL", () => {
    const codes = [...ACCESS_REFUSAL_CODES, ...LIMIT_REFUSAL_CODES];
    expect(new Set(codes).size).toBe(codes.length);
    for (const code of codes) {
      const reason = REFUSAL_REASONS[code];
      expect(reason.title && reason.explanation && reason.fix).toBeTruthy();
      expect(REQUEST_LOG_OUTCOME_CATEGORIES).toContain(reason.outcomeCategory);
      expect(CALLER_RESPONSES[reason.callerResponse]).toBeTruthy();
      // Fits the log's failure_code column as stored.
      expect(code.length).toBeLessThanOrEqual(128);
      expect(refusalDocsUrl(code)).toMatch(/^https:\/\/hypequery\.com\/docs\/errors\/[a-z-]+$/);
    }
    expect(refusalDocsUrl("HQ_CLOUD_ACCESS_TENANT_DISABLED")).toBe(
      "https://hypequery.com/docs/errors/access-tenant-disabled",
    );
  });

  it("groups token causes under one 401 and tenant causes under one 403", () => {
    const callerResponses = new Set(
      ACCESS_REFUSAL_CODES.map((code) => REFUSAL_REASONS[code].callerResponse),
    );
    expect([...callerResponses].sort()).toEqual([
      "tenant-forbidden",
      "tenant-invalid",
      "unauthenticated",
    ]);
  });

  it("reads explanations only for its own codes", () => {
    expect(refusalReasonFor("HQ_CLOUD_ACCESS_TOKEN_EXPIRED")?.title).toBe("Token expired");
    expect(refusalReasonFor("HQ_CLOUD_TENANT_DAILY_QUOTA_EXCEEDED")?.title).toBe(
      "Customer daily quota",
    );
    expect(refusalReasonFor("HQ_SEMANTIC_FORBIDDEN")).toBeNull();
    expect(refusalReasonFor("toString")).toBeNull();
    expect(refusalReasonFor(null)).toBeNull();
    expect(isAccessRefusalCode("HQ_CLOUD_ACCESS_TENANT_DISABLED")).toBe(true);
    expect(isAccessRefusalCode("HQ_CLOUD_TENANT_RATE_LIMITED")).toBe(false);
  });

  it("names each tenant-policy refusal", () => {
    expect(tenantResolutionRefusal("missing")).toBe("HQ_CLOUD_ACCESS_TENANT_REQUIRED");
    expect(tenantResolutionRefusal("forbidden")).toBe("HQ_CLOUD_ACCESS_TENANT_NOT_ALLOWED");
    expect(tenantResolutionRefusal("invalid-policy")).toBe("HQ_CLOUD_ACCESS_TENANT_POLICY_INVALID");
  });
});
