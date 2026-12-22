/**
 * How people sign in to this deployment (decision 0034 §9), read from the
 * environment. Our hosted deployment keeps magic links and Google. A
 * self-hosted instance signs in with email and password unless that is turned
 * off, with a magic link when it has mail, and through any provider it has
 * credentials for. Every provider is free.
 */

import { isHostedCloud } from "@/lib/entitlements/instance";
import { mailProvider, type MailProvider } from "@/lib/mail/transport";

type Environment = Readonly<Record<string, string | undefined>>;

export type OAuthCredentials = { readonly clientId: string; readonly clientSecret: string };

export const SOCIAL_PROVIDERS = ["google", "github", "gitlab", "microsoft"] as const;
export type SocialProviderId = (typeof SOCIAL_PROVIDERS)[number];
export const OIDC_PROVIDER_ID = "oidc";

export type SignInConfig = {
  readonly hosted: boolean;
  /** Email and password. Never on our hosted deployment. */
  readonly password: boolean;
  /** Only someone with a pending invitation may create an account. */
  readonly signUpDisabled: boolean;
  readonly mail: MailProvider | null;
  readonly google?: OAuthCredentials;
  readonly github?: OAuthCredentials;
  /** `issuer` for a self-managed GitLab. */
  readonly gitlab?: OAuthCredentials & { readonly issuer?: string };
  readonly microsoft?: OAuthCredentials & { readonly tenantId?: string };
  /** Any OpenID Connect provider: Okta, Keycloak, Authentik, Auth0 and the like. */
  readonly oidc?: OAuthCredentials & { readonly issuer: string; readonly name: string };
  /** Email domains that must sign in through a provider, lowercased. */
  readonly ssoEnforcedDomains: readonly string[];
  /** New accounts join this organisation: its first member as Owner, the rest in `role`. */
  readonly defaultOrganization?: { readonly id: string; readonly role: "admin" | "member" };
};

/** What the sign-in page needs. Safe to send to the browser: names and switches only. */
export type SignInMethods = {
  readonly password: boolean;
  readonly magicLink: boolean;
  readonly signUp: boolean;
  /** Passwords can be reset by mail. */
  readonly passwordReset: boolean;
  readonly providers: readonly {
    readonly id: SocialProviderId | typeof OIDC_PROVIDER_ID;
    readonly label: string;
  }[];
  /** Whether our Terms and Privacy Policy apply: only on our hosted deployment. */
  readonly hosted: boolean;
};

const LABELS: Readonly<Record<SocialProviderId, string>> = {
  google: "Google",
  github: "GitHub",
  gitlab: "GitLab",
  microsoft: "Microsoft",
};

function value(environment: Environment, name: string) {
  return environment[name]?.trim() || undefined;
}

function flag(environment: Environment, name: string, errors: string[]): boolean {
  const raw = value(environment, name);
  if (raw !== undefined && raw !== "true" && raw !== "false") {
    errors.push(`${name} must be "true" or "false".`);
  }
  return raw === "true";
}

function credentials(
  environment: Environment,
  idName: string,
  secretName: string,
  errors: string[],
): OAuthCredentials | undefined {
  const clientId = value(environment, idName);
  const clientSecret = value(environment, secretName);
  if (Boolean(clientId) !== Boolean(clientSecret)) {
    errors.push(`${idName} and ${secretName} must be configured together.`);
    return undefined;
  }
  return clientId && clientSecret ? { clientId, clientSecret } : undefined;
}

function httpsUrl(raw: string, name: string, errors: string[]): string | undefined {
  try {
    const url = new URL(raw);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) throw new Error();
    return raw.replace(/\/+$/, "");
  } catch {
    errors.push(`${name} must be an https URL.`);
    return undefined;
  }
}

const DOMAIN = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** Pushes every problem to `errors`; the returned config is usable only when none were added. */
export function parseSignInConfig(environment: Environment, errors: string[]): SignInConfig {
  const hosted = isHostedCloud(environment);
  const mail = mailProvider(environment);

  // Google: the build-time flag is still read. Unset, it follows the credentials.
  const googleFlag = value(environment, "NEXT_PUBLIC_GOOGLE_AUTH_ENABLED");
  if (googleFlag !== undefined && googleFlag !== "true" && googleFlag !== "false") {
    errors.push("NEXT_PUBLIC_GOOGLE_AUTH_ENABLED must be true or false.");
  }
  const googleCredentials = credentials(
    environment,
    "GOOGLE_CLIENT_ID",
    "GOOGLE_CLIENT_SECRET",
    errors,
  );
  if (googleFlag === "true" && !googleCredentials) {
    errors.push("Google authentication is enabled but its credentials are missing.");
  }
  const google = googleFlag === "false" ? undefined : googleCredentials;

  const github = credentials(
    environment,
    "AUTH_GITHUB_CLIENT_ID",
    "AUTH_GITHUB_CLIENT_SECRET",
    errors,
  );
  const gitlabCredentials = credentials(
    environment,
    "AUTH_GITLAB_CLIENT_ID",
    "AUTH_GITLAB_CLIENT_SECRET",
    errors,
  );
  const gitlabIssuerRaw = value(environment, "AUTH_GITLAB_ISSUER");
  const gitlabIssuer = gitlabIssuerRaw
    ? httpsUrl(gitlabIssuerRaw, "AUTH_GITLAB_ISSUER", errors)
    : undefined;
  const microsoftCredentials = credentials(
    environment,
    "AUTH_MICROSOFT_CLIENT_ID",
    "AUTH_MICROSOFT_CLIENT_SECRET",
    errors,
  );
  const tenantId = value(environment, "AUTH_MICROSOFT_TENANT_ID");
  if (tenantId && !/^[A-Za-z0-9.-]{1,128}$/.test(tenantId)) {
    errors.push("AUTH_MICROSOFT_TENANT_ID must be a tenant ID or domain.");
  }

  const oidcCredentials = credentials(
    environment,
    "AUTH_OIDC_CLIENT_ID",
    "AUTH_OIDC_CLIENT_SECRET",
    errors,
  );
  const oidcIssuerRaw = value(environment, "AUTH_OIDC_ISSUER");
  let oidc: SignInConfig["oidc"];
  if (oidcCredentials || oidcIssuerRaw) {
    if (!oidcCredentials || !oidcIssuerRaw) {
      errors.push(
        "AUTH_OIDC_CLIENT_ID, AUTH_OIDC_CLIENT_SECRET and AUTH_OIDC_ISSUER must be configured together.",
      );
    } else {
      const issuer = httpsUrl(oidcIssuerRaw, "AUTH_OIDC_ISSUER", errors);
      const name = value(environment, "AUTH_OIDC_NAME") ?? "single sign-on";
      if (name.length > 40) errors.push("AUTH_OIDC_NAME must be 40 characters or fewer.");
      if (issuer) oidc = { ...oidcCredentials, issuer, name };
    }
  }

  const signUpDisabled = flag(environment, "AUTH_DISABLE_SIGNUP", errors);
  const passwordDisabled = flag(environment, "AUTH_DISABLE_USERNAME_PASSWORD", errors);
  const password = !hosted && !passwordDisabled;

  const ssoEnforcedDomains = (value(environment, "AUTH_DOMAINS_WITH_SSO_ENFORCEMENT") ?? "")
    .split(",")
    .map((domain) => domain.trim().toLowerCase())
    .filter(Boolean);
  if (ssoEnforcedDomains.some((domain) => !DOMAIN.test(domain))) {
    errors.push("AUTH_DOMAINS_WITH_SSO_ENFORCEMENT must list email domains, such as example.com.");
  }

  const defaultOrganizationId = value(environment, "HYPEQUERY_DEFAULT_ORG_ID");
  const defaultRole = value(environment, "HYPEQUERY_DEFAULT_ORG_ROLE") ?? "member";
  if (defaultRole !== "member" && defaultRole !== "admin") {
    errors.push('HYPEQUERY_DEFAULT_ORG_ROLE must be "member" (a Developer) or "admin".');
  }
  if (defaultOrganizationId && !/^[A-Za-z0-9_-]{1,64}$/.test(defaultOrganizationId)) {
    errors.push("HYPEQUERY_DEFAULT_ORG_ID must be an organisation ID.");
  }

  if (hosted) {
    for (const name of [
      "AUTH_DISABLE_SIGNUP",
      "AUTH_DISABLE_USERNAME_PASSWORD",
      "HYPEQUERY_DEFAULT_ORG_ID",
      "SMTP_CONNECTION_URL",
    ]) {
      if (value(environment, name)) {
        errors.push(`${name} is for self-hosted instances: unset it or HYPEQUERY_CLOUD_REGION.`);
      }
    }
  }

  const config: SignInConfig = {
    hosted,
    password,
    signUpDisabled,
    mail,
    ssoEnforcedDomains,
    ...(google ? { google } : {}),
    ...(github ? { github } : {}),
    ...(gitlabCredentials
      ? { gitlab: { ...gitlabCredentials, ...(gitlabIssuer ? { issuer: gitlabIssuer } : {}) } }
      : {}),
    ...(microsoftCredentials
      ? { microsoft: { ...microsoftCredentials, ...(tenantId ? { tenantId } : {}) } }
      : {}),
    ...(oidc ? { oidc } : {}),
    ...(defaultOrganizationId
      ? {
          defaultOrganization: {
            id: defaultOrganizationId,
            role: defaultRole === "admin" ? ("admin" as const) : ("member" as const),
          },
        }
      : {}),
  };

  const methods = signInMethods(config);
  if (!methods.password && !methods.magicLink && methods.providers.length === 0) {
    errors.push(
      "No sign-in method is configured: enable passwords, configure mail (SMTP_CONNECTION_URL or AUTH_RESEND_KEY), or add a sign-in provider.",
    );
  }
  if (ssoEnforcedDomains.length > 0 && methods.providers.length === 0) {
    errors.push("AUTH_DOMAINS_WITH_SSO_ENFORCEMENT needs a sign-in provider to enforce.");
  }
  return config;
}

export function signInMethods(config: SignInConfig): SignInMethods {
  const providers: { id: SocialProviderId | typeof OIDC_PROVIDER_ID; label: string }[] = [];
  for (const id of SOCIAL_PROVIDERS) {
    if (config[id]) providers.push({ id, label: LABELS[id] });
  }
  if (config.oidc) providers.push({ id: OIDC_PROVIDER_ID, label: config.oidc.name });
  return {
    password: config.password,
    magicLink: config.mail !== null,
    signUp: !config.signUpDisabled,
    passwordReset: config.password && config.mail !== null,
    providers,
    hosted: config.hosted,
  };
}

/** Whether an address must sign in through a provider instead of a password or a link. */
export function mustUseSso(email: string, config: Pick<SignInConfig, "ssoEnforcedDomains">) {
  const domain = email.trim().toLowerCase().split("@").pop() ?? "";
  return config.ssoEnforcedDomains.includes(domain);
}
