/**
 * Identity provider presets for Customer access "We issue JWTs": each
 * fills the issuer, key set URL, audience and a tenant claim from the one or
 * two values a member knows (their Auth0 domain, Supabase project ref…).
 * Anything a preset fills stays editable.
 */

export const AUTH_PRESET_IDS = [
  "clerk",
  "auth0",
  "supabase",
  "cognito",
  "firebase",
  "custom",
] as const;
export type AuthPresetId = (typeof AUTH_PRESET_IDS)[number];

export interface AuthPresetField {
  readonly key: string;
  readonly label: string;
  readonly placeholder: string;
}

/** What a preset fills on the issuer form. */
export interface AuthPresetValues {
  readonly issuer: string;
  readonly jwksUri: string;
  readonly audience: string;
  readonly tenantClaim: string;
  readonly algorithms: readonly string[];
  readonly maxTokenLifetimeSeconds: number;
}

export interface AuthPreset {
  readonly id: AuthPresetId;
  readonly label: string;
  readonly fields: readonly AuthPresetField[];
  /** Where the audience and tenant claim come from, in the provider's terms. */
  readonly note: string;
  /** How the member's frontend gets the token to send, for the agent prompt. */
  readonly getToken: string;
  readonly build: (values: Readonly<Record<string, string>>) => AuthPresetValues;
}

/** A bare host from what a member pastes: no scheme, path or trailing dot. */
export function bareHost(value: string): string {
  return value
    .trim()
    .replace(/^[a-z]+:\/\//i, "")
    .replace(/[/?#].*$/, "")
    .replace(/\.$/, "")
    .toLowerCase();
}

/** The value, or its `<placeholder>` while it's empty, so the pattern shows. */
const or = (value: string | undefined, placeholder: string) => value?.trim() || `<${placeholder}>`;

export const AUTH_PRESETS: Readonly<Record<AuthPresetId, AuthPreset>> = {
  clerk: {
    id: "clerk",
    label: "Clerk",
    fields: [
      {
        key: "frontendApi",
        label: "Frontend API host",
        placeholder: "your-app-12.clerk.accounts.dev",
      },
    ],
    note: "Clerk session tokens carry no audience or organization claim by default. Create a JWT template named hypequery with an aud claim matching the audience below and org_id set to {{org.id}}. Never take the customer from user-editable metadata (unsafe_metadata).",
    getToken: 'const token = await getToken({ template: "hypequery" }); // useAuth() from Clerk',
    build: (values) => {
      const issuer = `https://${or(values.frontendApi && bareHost(values.frontendApi), "instance")}`;
      return {
        issuer,
        jwksUri: `${issuer}/.well-known/jwks.json`,
        audience: "hypequery",
        tenantClaim: "org_id",
        algorithms: ["RS256"],
        maxTokenLifetimeSeconds: 3_600,
      };
    },
  },
  auth0: {
    id: "auth0",
    label: "Auth0",
    fields: [{ key: "domain", label: "Auth0 domain", placeholder: "acme.us.auth0.com" }],
    note: "The audience is your Auth0 API's identifier. With Auth0 Organizations, tokens carry org_id; otherwise add a namespaced claim (like https://acme.com/org_id) in a post-login Action, read from app_metadata: users can change their own user_metadata. Auth0 API tokens last 24 hours by default; shorten that and the lifetime below to match.",
    getToken:
      "const token = await getAccessTokenSilently({ authorizationParams: { audience: AUDIENCE } }); // useAuth0()",
    build: (values) => {
      const issuer = `https://${or(values.domain && bareHost(values.domain), "tenant.auth0.com")}/`;
      return {
        issuer,
        // Auth0's issuer ends in a slash, so the path follows it directly.
        jwksUri: `${issuer}.well-known/jwks.json`,
        audience: "<your API identifier>",
        tenantClaim: "org_id",
        algorithms: ["RS256"],
        maxTokenLifetimeSeconds: 86_400,
      };
    },
  },
  supabase: {
    id: "supabase",
    label: "Supabase",
    fields: [{ key: "projectRef", label: "Project ref", placeholder: "abcdefghijklmnopqrst" }],
    note: "Use asymmetric JWT signing keys (Project settings › JWT keys); legacy HS256 secrets can't be checked against a public key set. Add tenant_id to the access token with a custom access token hook that reads it from your own tables, never from user_metadata, which users can change themselves.",
    getToken: "const token = (await supabase.auth.getSession()).data.session?.access_token;",
    build: (values) => {
      const issuer = `https://${or(values.projectRef && bareHost(values.projectRef).replace(/\.supabase\.co$/, ""), "ref")}.supabase.co/auth/v1`;
      return {
        issuer,
        jwksUri: `${issuer}/.well-known/jwks.json`,
        audience: "authenticated",
        tenantClaim: "tenant_id",
        algorithms: ["ES256", "RS256"],
        maxTokenLifetimeSeconds: 3_600,
      };
    },
  },
  cognito: {
    id: "cognito",
    label: "Cognito",
    fields: [
      { key: "region", label: "Region", placeholder: "eu-west-1" },
      { key: "userPoolId", label: "User pool ID", placeholder: "eu-west-1_AbCdEfGhI" },
      { key: "clientId", label: "App client ID", placeholder: "1h57kf5cpq17m0eml12EXAMPLE" },
    ],
    note: "Send the ID token: its audience is the app client ID (access tokens have none). Store the customer in a custom attribute such as custom:tenant_id, and remove it from the app client's writable attributes: users can otherwise change it themselves and read another customer's rows.",
    getToken: "const token = (await fetchAuthSession()).tokens?.idToken?.toString(); // Amplify",
    build: (values) => {
      const issuer = `https://cognito-idp.${or(values.region, "region")}.amazonaws.com/${or(values.userPoolId, "userPoolId")}`;
      return {
        issuer,
        jwksUri: `${issuer}/.well-known/jwks.json`,
        audience: or(values.clientId, "app client ID"),
        tenantClaim: "custom:tenant_id",
        algorithms: ["RS256"],
        maxTokenLifetimeSeconds: 3_600,
      };
    },
  },
  firebase: {
    id: "firebase",
    label: "Firebase",
    fields: [{ key: "projectId", label: "Project ID", placeholder: "acme-prod" }],
    note: "Firebase ID tokens use your project ID as the audience. Set tenant_id as a custom claim with the Admin SDK (setCustomUserClaims).",
    getToken: "const token = await getAuth().currentUser?.getIdToken();",
    build: (values) => {
      const projectId = or(values.projectId, "projectId");
      return {
        issuer: `https://securetoken.google.com/${projectId}`,
        jwksUri:
          "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com",
        audience: projectId,
        tenantClaim: "tenant_id",
        algorithms: ["RS256"],
        maxTokenLifetimeSeconds: 3_600,
      };
    },
  },
  custom: {
    id: "custom",
    label: "Custom",
    fields: [],
    note: "Any provider that signs tokens with RS, PS, ES or EdDSA keys published at a public https JWKS URL.",
    getToken: "const token = /* your provider's signed-in user token */;",
    build: () => ({
      issuer: "",
      jwksUri: "",
      audience: "",
      tenantClaim: "tenant_id",
      algorithms: ["RS256", "ES256"],
      maxTokenLifetimeSeconds: 3_600,
    }),
  },
};

/** Whether every value the preset asks for is filled in. */
export function presetComplete(preset: AuthPreset, values: Readonly<Record<string, string>>) {
  return preset.fields.every((field) => (values[field.key] ?? "").trim().length > 0);
}

/** The preset a saved issuer most likely came from, so editing reopens it. */
export function presetForIssuer(issuer: string): AuthPresetId {
  let host: string;
  try {
    host = new URL(issuer).hostname;
  } catch {
    return "custom";
  }
  if (host.endsWith(".clerk.accounts.dev") || host.startsWith("clerk.")) return "clerk";
  if (host.endsWith(".auth0.com")) return "auth0";
  if (host.endsWith(".supabase.co")) return "supabase";
  if (/^cognito-idp\.[a-z0-9-]+\.amazonaws\.com$/.test(host)) return "cognito";
  if (host === "securetoken.google.com") return "firebase";
  return "custom";
}

/**
 * The form after a preset value changes: every field follows the preset,
 * except one the member edited away from what the preset last filled, which
 * keeps their edit.
 */
export function rebuildPresetFields(
  preset: AuthPreset,
  previous: Readonly<Record<string, string>>,
  next: Readonly<Record<string, string>>,
  current: AuthPresetValues,
): AuthPresetValues {
  const before = preset.build(previous);
  const after = preset.build(next);
  const keep = <K extends keyof AuthPresetValues>(key: K) =>
    current[key] === before[key] ? after[key] : current[key];
  return {
    issuer: keep("issuer"),
    jwksUri: keep("jwksUri"),
    audience: keep("audience"),
    tenantClaim: keep("tenantClaim"),
    algorithms: keep("algorithms"),
    maxTokenLifetimeSeconds: keep("maxTokenLifetimeSeconds"),
  };
}

/** Whether a field still holds a preset's `<placeholder>`. */
export const hasPlaceholder = (value: string) => /<[^>]+>/.test(value);
