import { describe, expect, it } from "vitest";
import { auditActorLabel, auditEventSummary } from "./view";

const base = {
  actorType: "user" as const,
  actorUserId: "user-1",
  actorName: "Ada",
  actorEmail: "ada@example.com",
  action: "release.published",
  targetId: "v3",
  metadata: {},
};

describe("audit event view", () => {
  it("names the actor by type", () => {
    expect(auditActorLabel(base)).toBe("Ada");
    expect(auditActorLabel({ ...base, actorName: null, actorEmail: null })).toBe("Deleted user");
    expect(auditActorLabel({ ...base, actorType: "api_key" })).toBe("Deploy key (issued by Ada)");
    expect(auditActorLabel({ ...base, actorType: "system", actorUserId: null })).toBe("System");
  });

  it("says when a member acted through a management token or the connector (AG-09e-2)", () => {
    const via = (value: string) => ({ ...base, metadata: { ...base.metadata, via: value } });
    expect(auditActorLabel(via("management-token"))).toBe("Ada (management token)");
    expect(auditActorLabel(via("connector"))).toBe("Ada (Claude connector)");
    expect(auditActorLabel(via("constructor"))).toBe("Ada");
  });

  it("summarizes a per-customer limits change", () => {
    expect(
      auditEventSummary({
        ...base,
        action: "customer_access.tenant_limits_changed",
        metadata: { requestsPerMinute: 60, dailyExecutions: null },
      }),
    ).toBe("60 a minute · default a day · per customer");
    expect(
      auditEventSummary({
        ...base,
        action: "customer_access.tenant_limits_changed",
        metadata: { requestsPerMinute: null, dailyExecutions: 500, chatTokensPerMonth: 2_000_000 },
      }),
    ).toBe("default a minute · 500 a day · 2000000 chat tokens a month · per customer");
  });

  it("summarizes a JWT issuer save, with what it replaced", () => {
    const saved = (metadata: Record<string, string | readonly string[] | null>) =>
      auditEventSummary({ ...base, action: "customer_access.jwt_issuer_saved", metadata });
    expect(
      saved({
        issuer: "https://acme.eu.auth0.com/",
        previousIssuer: "https://acme.eu.auth0.com/",
        jwksUri: "https://evil.example/jwks.json",
        previousJwksUri: "https://acme.eu.auth0.com/.well-known/jwks.json",
        tenantClaim: "team_id",
        previousTenantClaim: "org_id",
      }),
    ).toBe(
      "acme.eu.auth0.com/ · keys acme.eu.auth0.com/.well-known/jwks.json → evil.example/jwks.json · tenant claim org_id → team_id",
    );
    // A first save: nothing replaced.
    expect(
      saved({
        issuer: "https://acme.eu.auth0.com/",
        jwksUri: "https://acme.eu.auth0.com/.well-known/jwks.json",
        tenantClaim: "org_id",
        previousIssuer: null,
        previousTenantClaim: null,
      }),
    ).toBe("acme.eu.auth0.com/ · keys acme.eu.auth0.com/.well-known/jwks.json");
  });

  // Shared identity-provider hosts (a Cognito pool, an Entra tenant, a
  // Keycloak realm) tell issuers apart by path: a swap there is a change.
  it("shows an issuer swap on the same host, and the roles and scopes it sets", () => {
    expect(
      auditEventSummary({
        ...base,
        action: "customer_access.jwt_issuer_saved",
        metadata: {
          issuer: "https://cognito-idp.eu-west-1.amazonaws.com/eu-west-1_Attacker",
          previousIssuer: "https://cognito-idp.eu-west-1.amazonaws.com/eu-west-1_Acme",
          jwksUri:
            "https://cognito-idp.eu-west-1.amazonaws.com/eu-west-1_Attacker/.well-known/jwks.json",
          previousJwksUri:
            "https://cognito-idp.eu-west-1.amazonaws.com/eu-west-1_Acme/.well-known/jwks.json",
          roles: ["viewer", "admin"],
          scopes: ["datasets:read"],
        },
      }),
    ).toBe(
      "cognito-idp.eu-west-1.amazonaws.com/eu-west-1_Acme → cognito-idp.eu-west-1.amazonaws.com/eu-west-1_Attacker · keys cognito-idp.eu-west-1.amazonaws.com/eu-west-1_Acme/.well-known/jwks.json → cognito-idp.eu-west-1.amazonaws.com/eu-west-1_Attacker/.well-known/jwks.json · roles viewer, admin · scopes datasets:read",
    );
  });

  it("shows a key change made in the query string alone", () => {
    expect(
      auditEventSummary({
        ...base,
        action: "customer_access.jwt_issuer_saved",
        metadata: {
          issuer: "https://acme.b2clogin.com/tfp/acme/v2.0/",
          previousIssuer: "https://acme.b2clogin.com/tfp/acme/v2.0/",
          jwksUri: "https://acme.b2clogin.com/acme/discovery/v2.0/keys",
          previousJwksUri: "https://acme.b2clogin.com/acme/discovery/v2.0/keys",
          jwksUriChanged: true,
        },
      }),
    ).toBe(
      "acme.b2clogin.com/tfp/acme/v2.0/ · keys acme.b2clogin.com/acme/discovery/v2.0/keys?… → acme.b2clogin.com/acme/discovery/v2.0/keys?…",
    );
  });

  it("summarizes a removed JWT issuer", () => {
    expect(
      auditEventSummary({
        ...base,
        action: "customer_access.jwt_issuer_removed",
        metadata: {
          issuer: "https://acme.eu.auth0.com/",
          jwksUri: "https://acme.eu.auth0.com/.well-known/jwks.json",
        },
      }),
    ).toBe("acme.eu.auth0.com/ · keys acme.eu.auth0.com/.well-known/jwks.json");
  });

  it("summarizes publishes, role changes and keys", () => {
    expect(
      auditEventSummary({
        ...base,
        metadata: { project: "analytics", environment: "production", draftName: "revenue" },
      }),
    ).toBe("v3 · analytics · from draft revenue");
    expect(
      auditEventSummary({
        ...base,
        action: "member.role_changed",
        metadata: { email: "bob@example.com", previousRole: "member", role: "admin" },
      }),
    ).toBe("bob@example.com: Developer → Admin");
    expect(
      auditEventSummary({
        ...base,
        action: "api_key.created",
        metadata: { kind: "deploy", label: "CI", tokenPrefix: "hqdp_v1_ab" },
      }),
    ).toBe("Deploy key · “CI” · hqdp_v1_ab");
  });

  it("summarizes a signing key by its label and kid (AG-18a)", () => {
    expect(
      auditEventSummary({
        ...base,
        action: "signing_key.revoked",
        metadata: { label: "Production", kid: "hqsk_abc" },
      }),
    ).toBe("“Production” · hqsk_abc");
  });

  it("summarizes groups and limited dashboard tags", () => {
    const summary = (action: string, metadata: Record<string, string | string[]>) =>
      auditEventSummary({ ...base, targetId: "id-1", action, metadata });
    expect(summary("member_group.member_added", { group: "Finance", email: "a@b.co" })).toBe(
      "Finance · a@b.co",
    );
    expect(summary("member_group.renamed", { group: "Money", previousGroup: "Finance" })).toBe(
      "Finance → Money",
    );
    expect(summary("member_group.deleted", { group: "Finance", tags: ["Pay", "Tax"] })).toBe(
      "Finance · tags Pay, Tax",
    );
    expect(summary("dashboard_tag.granted", { tag: "Pay", group: "Finance" })).toBe(
      "“Pay” · Finance",
    );
    expect(summary("dashboard.restricted_tag_removed", { tag: "Pay" })).toBe(
      "“Pay” · dashboard id-1",
    );
  });
});
