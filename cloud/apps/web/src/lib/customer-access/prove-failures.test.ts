import { describe, expect, it } from "vitest";
import {
  describeProveFailure,
  failureFromGatewayResponse,
  type ProveFailure,
} from "./prove-failures";

const context = { origin: "https://app.acme.com", tenantId: "northwind", dataset: "orders" };

describe("named Customer access failures", () => {
  it("names each cause the plan lists in one sentence", () => {
    const named: [ProveFailure, RegExp][] = [
      [
        { code: "jwks-unreachable", jwksUri: "https://x/jwks.json" },
        /couldn't fetch your key set at https:\/\/x\/jwks\.json/,
      ],
      [
        { code: "audience-mismatch", expected: "https://api.acme.com", actual: ["other"] },
        /audience is other, but Settings › Customer access › Setup expects https:\/\/api\.acme\.com/,
      ],
      [{ code: "tenant-claim-missing", claim: "org_id" }, /no org_id claim/],
      [
        { code: "tenant-not-registered", tenantId: "northwind" },
        /"northwind" isn't registered.*only accepts registered customers/,
      ],
      [
        { code: "origin-not-listed", origin: "https://app.acme.com" },
        /https:\/\/app\.acme\.com isn't an allowed origin.*Where your app runs/,
      ],
      [{ code: "no-scoped-dataset" }, /No published dataset is scoped by customer/],
      [{ code: "permission-set-missing" }, /No permission set/],
      [{ code: "permission-set-unknown", name: "vip" }, /names the permission set "vip"/],
    ];
    for (const [failure, sentence] of named)
      expect(describeProveFailure(failure)).toMatch(sentence);
  });

  it("says when the audience is missing rather than listing nothing", () => {
    expect(
      describeProveFailure({ code: "audience-mismatch", expected: "a", actual: [] }),
    ).toContain("audience is missing");
  });

  it("maps the gateway's refusals to their causes", () => {
    const body = (code: string) => ({ error: { code, message: "m" } });
    expect(
      failureFromGatewayResponse(403, body("HQ_CLOUD_EMBED_ORIGIN_NOT_ALLOWED"), context),
    ).toEqual({
      code: "origin-not-listed",
      origin: "https://app.acme.com",
    });
    expect(
      failureFromGatewayResponse(401, body("HQ_CLOUD_GATEWAY_UNAUTHENTICATED"), context).code,
    ).toBe("token-rejected");
    expect(
      failureFromGatewayResponse(403, body("HQ_CLOUD_GATEWAY_TENANT_FORBIDDEN"), context),
    ).toEqual({
      code: "tenant-forbidden",
      tenantId: "northwind",
    });
    expect(failureFromGatewayResponse(404, body("HQ_CLOUD_GATEWAY_NOT_FOUND"), context)).toEqual({
      code: "dataset-not-in-permission-set",
      dataset: "orders",
    });
    expect(
      failureFromGatewayResponse(503, body("HQ_CLOUD_EMBED_NOT_CONFIGURED"), context).code,
    ).toBe("signing-not-configured");
  });

  it("keeps the message of a dataset failure it doesn't recognise", () => {
    const failure = failureFromGatewayResponse(
      503,
      { error: { type: "SERVICE_UNAVAILABLE", message: "Executor busy", details: { code: "X" } } },
      context,
    );
    expect(failure).toEqual({ code: "query-failed", status: 503, message: "Executor busy" });
    expect(describeProveFailure(failure)).toBe(
      "The query reached the gateway but failed (503): Executor busy",
    );
    expect(failureFromGatewayResponse(500, null, context)).toEqual({
      code: "query-failed",
      status: 500,
      message: "HTTP 500",
    });
  });
});
