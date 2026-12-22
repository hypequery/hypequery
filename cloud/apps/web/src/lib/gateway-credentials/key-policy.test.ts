import { describe, expect, it } from "vitest";
import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import { datasetReach, keyPolicyOf, unusedClaims } from "./key-policy";

type Dataset = ProtocolDeploymentContract["datasets"][number];

function dataset(
  name: string,
  endpoint:
    | { access: "public" }
    | { access: "authenticated"; roles?: string[]; scopes?: string[]; tenant?: boolean }
    | null,
): Dataset {
  return {
    name,
    tenant: { kind: "not-required" },
    ...(endpoint
      ? {
          endpoint: {
            path: `/${name}`,
            access:
              endpoint.access === "public"
                ? { kind: "public" }
                : {
                    kind: "authenticated",
                    roles: endpoint.roles ?? [],
                    scopes: endpoint.scopes ?? [],
                  },
            tenant:
              endpoint.access === "authenticated" && endpoint.tenant
                ? { kind: "required", column: "tenant_id" }
                : { kind: "not-required" },
          },
        }
      : {}),
  } as unknown as Dataset;
}

const policy = keyPolicyOf([
  dataset("revenue", { access: "authenticated", roles: ["finance"], scopes: ["billing:read"] }),
  dataset("orders", { access: "authenticated", scopes: ["orders:read"], tenant: true }),
  dataset("status", { access: "public" }),
  dataset("open", { access: "authenticated" }),
  dataset("internal_only", null),
]);

describe("keyPolicyOf", () => {
  it("lists published datasets with what each requires, and the choices across them", () => {
    expect(policy.datasets.map((entry) => entry.name)).toEqual([
      "open",
      "orders",
      "revenue",
      "status",
    ]);
    expect(policy.roles).toEqual(["finance"]);
    expect(policy.scopes).toEqual(["billing:read", "orders:read"]);
    expect(policy.datasets.find((entry) => entry.name === "orders")?.customerScoped).toBe(true);
    expect(policy.datasets.find((entry) => entry.name === "status")?.public).toBe(true);
  });
});

describe("datasetReach", () => {
  it("needs every role and scope a dataset lists", () => {
    const { callable, blocked } = datasetReach(policy, ["finance"], ["orders:read"]);
    expect(callable.map((entry) => entry.name)).toEqual(["open", "orders", "status"]);
    expect(blocked).toEqual([
      expect.objectContaining({ missingRoles: [], missingScopes: ["billing:read"] }),
    ]);
  });

  it("reaches only datasets that ask for nothing, with no roles or scopes", () => {
    const { callable } = datasetReach(policy, [], []);
    expect(callable.map((entry) => entry.name)).toEqual(["open", "status"]);
  });
});

describe("unusedClaims", () => {
  it("flags claims no dataset asks for, but never mcp:invoke", () => {
    expect(unusedClaims(policy, ["finance", "admin"], ["mcp:invoke", "x:y"])).toEqual({
      roles: ["admin"],
      scopes: ["x:y"],
    });
  });
});
