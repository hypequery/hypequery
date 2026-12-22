import { describe, expect, it } from "vitest";

import { mustUseSso, parseSignInConfig, signInMethods } from "./config";

function parse(environment: Record<string, string | undefined>) {
  const errors: string[] = [];
  const config = parseSignInConfig(environment, errors);
  return { config, errors, methods: signInMethods(config) };
}

const HOSTED = {
  HYPEQUERY_CLOUD_REGION: "eu",
  AUTH_RESEND_KEY: "re_test",
  EMAIL_FROM: "login@example.com",
  NEXT_PUBLIC_GOOGLE_AUTH_ENABLED: "false",
};

describe("sign-in methods (decision 0034 §9)", () => {
  it("is magic link and Google on our hosted deployment, never a password", () => {
    expect(parse(HOSTED)).toMatchObject({
      errors: [],
      methods: { password: false, magicLink: true, signUp: true, providers: [], hosted: true },
    });
    const withGoogle = parse({
      ...HOSTED,
      NEXT_PUBLIC_GOOGLE_AUTH_ENABLED: "true",
      GOOGLE_CLIENT_ID: "id",
      GOOGLE_CLIENT_SECRET: "secret",
    });
    expect(withGoogle.methods.providers).toEqual([{ id: "google", label: "Google" }]);
    expect(parse({ ...HOSTED, NEXT_PUBLIC_GOOGLE_AUTH_ENABLED: "true" }).errors).toEqual([
      "Google authentication is enabled but its credentials are missing.",
    ]);
  });

  it("refuses the self-hosted switches on our hosted deployment", () => {
    for (const name of [
      "AUTH_DISABLE_SIGNUP",
      "AUTH_DISABLE_USERNAME_PASSWORD",
      "HYPEQUERY_DEFAULT_ORG_ID",
    ]) {
      expect(parse({ ...HOSTED, [name]: "true" }).errors).toContain(
        `${name} is for self-hosted instances: unset it or HYPEQUERY_CLOUD_REGION.`,
      );
    }
  });

  it("is email and password on a self-hosted instance with nothing configured", () => {
    expect(parse({})).toMatchObject({
      errors: [],
      methods: {
        password: true,
        magicLink: false,
        passwordReset: false,
        signUp: true,
        providers: [],
        hosted: false,
      },
    });
  });

  it("adds magic links and password reset once mail is configured", () => {
    for (const mail of [
      { SMTP_CONNECTION_URL: "smtp://user:pass@mail.example.com:587" },
      { AUTH_RESEND_KEY: "re_test" },
    ]) {
      expect(parse({ ...mail, EMAIL_FROM: "a@example.com" }).methods).toMatchObject({
        password: true,
        magicLink: true,
        passwordReset: true,
      });
    }
  });

  it("offers every provider that has credentials, in a fixed order", () => {
    const { methods, errors, config } = parse({
      AUTH_OIDC_CLIENT_ID: "id",
      AUTH_OIDC_CLIENT_SECRET: "secret",
      AUTH_OIDC_ISSUER: "https://id.example.com/realms/main/",
      AUTH_OIDC_NAME: "Keycloak",
      AUTH_MICROSOFT_CLIENT_ID: "id",
      AUTH_MICROSOFT_CLIENT_SECRET: "secret",
      AUTH_MICROSOFT_TENANT_ID: "contoso.onmicrosoft.com",
      AUTH_GITLAB_CLIENT_ID: "id",
      AUTH_GITLAB_CLIENT_SECRET: "secret",
      AUTH_GITLAB_ISSUER: "https://gitlab.example.com",
      AUTH_GITHUB_CLIENT_ID: "id",
      AUTH_GITHUB_CLIENT_SECRET: "secret",
      GOOGLE_CLIENT_ID: "id",
      GOOGLE_CLIENT_SECRET: "secret",
    });
    expect(errors).toEqual([]);
    expect(methods.providers).toEqual([
      { id: "google", label: "Google" },
      { id: "github", label: "GitHub" },
      { id: "gitlab", label: "GitLab" },
      { id: "microsoft", label: "Microsoft" },
      { id: "oidc", label: "Keycloak" },
    ]);
    expect(config.oidc?.issuer).toBe("https://id.example.com/realms/main");
    expect(config.gitlab?.issuer).toBe("https://gitlab.example.com");
    expect(config.microsoft?.tenantId).toBe("contoso.onmicrosoft.com");
    // Nothing secret reaches the browser's copy.
    expect(JSON.stringify(methods)).not.toContain("secret");
  });

  it("names half-configured providers", () => {
    expect(parse({ AUTH_GITHUB_CLIENT_ID: "id" }).errors).toEqual([
      "AUTH_GITHUB_CLIENT_ID and AUTH_GITHUB_CLIENT_SECRET must be configured together.",
    ]);
    expect(parse({ AUTH_OIDC_ISSUER: "https://id.example.com" }).errors).toEqual([
      "AUTH_OIDC_CLIENT_ID, AUTH_OIDC_CLIENT_SECRET and AUTH_OIDC_ISSUER must be configured together.",
    ]);
    expect(
      parse({
        AUTH_OIDC_CLIENT_ID: "id",
        AUTH_OIDC_CLIENT_SECRET: "secret",
        AUTH_OIDC_ISSUER: "http://id.example.com",
      }).errors,
    ).toEqual(["AUTH_OIDC_ISSUER must be an https URL."]);
  });

  it("refuses an instance nobody could sign in to", () => {
    expect(parse({ AUTH_DISABLE_USERNAME_PASSWORD: "true" }).errors).toEqual([
      expect.stringMatching(/^No sign-in method is configured/),
    ]);
    expect(
      parse({
        AUTH_DISABLE_USERNAME_PASSWORD: "true",
        AUTH_GITHUB_CLIENT_ID: "id",
        AUTH_GITHUB_CLIENT_SECRET: "secret",
      }),
    ).toMatchObject({ errors: [], methods: { password: false, magicLink: false } });
  });

  it("reads invite-only sign-up, the default organisation and enforced SSO domains", () => {
    const { config, errors, methods } = parse({
      AUTH_DISABLE_SIGNUP: "true",
      HYPEQUERY_DEFAULT_ORG_ID: "org_main",
      HYPEQUERY_DEFAULT_ORG_ROLE: "admin",
      AUTH_DOMAINS_WITH_SSO_ENFORCEMENT: "Example.com, acme.io",
      AUTH_GITHUB_CLIENT_ID: "id",
      AUTH_GITHUB_CLIENT_SECRET: "secret",
    });
    expect(errors).toEqual([]);
    expect(methods.signUp).toBe(false);
    expect(config.defaultOrganization).toEqual({ id: "org_main", role: "admin" });
    expect(mustUseSso(" Jane@EXAMPLE.com ", config)).toBe(true);
    expect(mustUseSso("jane@other.com", config)).toBe(false);

    expect(parse({ HYPEQUERY_DEFAULT_ORG_ROLE: "owner" }).errors[0]).toMatch(
      /HYPEQUERY_DEFAULT_ORG_ROLE/,
    );
    expect(parse({ AUTH_DISABLE_SIGNUP: "yes" }).errors[0]).toMatch(/AUTH_DISABLE_SIGNUP/);
    expect(parse({ AUTH_DOMAINS_WITH_SSO_ENFORCEMENT: "example.com" }).errors).toEqual([
      "AUTH_DOMAINS_WITH_SSO_ENFORCEMENT needs a sign-in provider to enforce.",
    ]);
    expect(
      parse({
        AUTH_DOMAINS_WITH_SSO_ENFORCEMENT: "not a domain",
        AUTH_GITHUB_CLIENT_ID: "id",
        AUTH_GITHUB_CLIENT_SECRET: "secret",
      }).errors[0],
    ).toMatch(/must list email domains/);
  });
});
