import { describe, expect, it } from "vitest";
import {
  AUTH_PRESETS,
  bareHost,
  hasPlaceholder,
  presetComplete,
  presetForIssuer,
  rebuildPresetFields,
} from "./auth-presets";

describe("identity provider presets", () => {
  it("fills Auth0's issuer with its trailing slash and the key set right after it", () => {
    const values = AUTH_PRESETS.auth0.build({ domain: "https://acme.us.auth0.com/" });
    expect(values.issuer).toBe("https://acme.us.auth0.com/");
    expect(values.jwksUri).toBe("https://acme.us.auth0.com/.well-known/jwks.json");
    expect(values.tenantClaim).toBe("org_id");
  });

  it("fills Clerk's instance issuer and key set", () => {
    const values = AUTH_PRESETS.clerk.build({ frontendApi: "your-app-12.clerk.accounts.dev" });
    expect(values.issuer).toBe("https://your-app-12.clerk.accounts.dev");
    expect(values.jwksUri).toBe("https://your-app-12.clerk.accounts.dev/.well-known/jwks.json");
  });

  it("fills Supabase's auth issuer from a ref or a pasted project URL", () => {
    for (const projectRef of ["abcdefgh", "https://abcdefgh.supabase.co"]) {
      const values = AUTH_PRESETS.supabase.build({ projectRef });
      expect(values.issuer).toBe("https://abcdefgh.supabase.co/auth/v1");
      expect(values.jwksUri).toBe("https://abcdefgh.supabase.co/auth/v1/.well-known/jwks.json");
      expect(values.audience).toBe("authenticated");
    }
  });

  it("fills Cognito's pool issuer, key set, and the app client as audience", () => {
    const values = AUTH_PRESETS.cognito.build({
      region: "eu-west-1",
      userPoolId: "eu-west-1_AbC",
      clientId: "client-1",
    });
    expect(values.issuer).toBe("https://cognito-idp.eu-west-1.amazonaws.com/eu-west-1_AbC");
    expect(values.jwksUri).toBe(
      "https://cognito-idp.eu-west-1.amazonaws.com/eu-west-1_AbC/.well-known/jwks.json",
    );
    expect(values.audience).toBe("client-1");
    expect(values.tenantClaim).toBe("custom:tenant_id");
  });

  it("fills Firebase's securetoken issuer, Google's key set and the project as audience", () => {
    const values = AUTH_PRESETS.firebase.build({ projectId: "acme-prod" });
    expect(values).toMatchObject({
      issuer: "https://securetoken.google.com/acme-prod",
      jwksUri:
        "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com",
      audience: "acme-prod",
    });
  });

  it("shows the pattern with placeholders until the values are filled", () => {
    expect(AUTH_PRESETS.auth0.build({}).issuer).toBe("https://<tenant.auth0.com>/");
    expect(presetComplete(AUTH_PRESETS.cognito, { region: "eu-west-1" })).toBe(false);
    expect(presetComplete(AUTH_PRESETS.firebase, { projectId: " acme " })).toBe(true);
    expect(presetComplete(AUTH_PRESETS.custom, {})).toBe(true);
  });

  it("only offers asymmetric algorithms", () => {
    for (const preset of Object.values(AUTH_PRESETS)) {
      for (const algorithm of preset.build({}).algorithms) expect(algorithm).not.toMatch(/^HS/);
    }
  });

  it("recognises which provider a saved issuer came from", () => {
    expect(presetForIssuer("https://acme.eu.auth0.com/")).toBe("auth0");
    expect(presetForIssuer("https://x.clerk.accounts.dev")).toBe("clerk");
    expect(presetForIssuer("https://abc.supabase.co/auth/v1")).toBe("supabase");
    expect(presetForIssuer("https://cognito-idp.us-east-1.amazonaws.com/us-east-1_x")).toBe(
      "cognito",
    );
    expect(presetForIssuer("https://securetoken.google.com/p")).toBe("firebase");
    expect(presetForIssuer("https://login.acme.com")).toBe("custom");
    expect(presetForIssuer("not a url")).toBe("custom");
  });

  it("reduces a pasted URL to its host", () => {
    expect(bareHost(" HTTPS://Acme.us.auth0.com/authorize?x=1 ")).toBe("acme.us.auth0.com");
  });

  it("follows the preset as values are typed, but keeps a field the member edited", () => {
    const preset = AUTH_PRESETS.cognito;
    const filled = preset.build({ region: "eu-west-1" });
    const edited = { ...filled, tenantClaim: "custom:org" };
    const next = rebuildPresetFields(
      preset,
      { region: "eu-west-1" },
      { region: "eu-west-1", userPoolId: "eu-west-1_X", clientId: "c" },
      edited,
    );
    expect(next.issuer).toBe("https://cognito-idp.eu-west-1.amazonaws.com/eu-west-1_X");
    expect(next.audience).toBe("c");
    expect(next.tenantClaim).toBe("custom:org");
    expect(hasPlaceholder(filled.issuer)).toBe(true);
    expect(hasPlaceholder(next.issuer)).toBe(false);
  });
});
