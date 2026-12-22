/**
 * How the hypequery app introduces itself (decision 0019 §14): the
 * MCP `serverInfo` sent on `initialize`, and the links Claude's and ChatGPT's
 * directories ask for. The listing's own copy is entered at submission;
 *these are what the server itself reports.
 */

export const APP_NAME = "hypequery";
export const APP_TITLE = "hypequery";
export const APP_DESCRIPTION =
  "Ask questions of your ClickHouse data through governed, typed datasets, and set up and " +
  "manage hypequery projects, data models and customer access.";
/**
 * The app for a customer of a company on hypequery: the data tools on
 * that company's project, and nothing a member manages.
 */
export const APP_CUSTOMER_DESCRIPTION =
  "Ask questions of the data a company on hypequery shares with you, through its governed, " +
  "typed datasets.";
/** What a project's own MCP endpoint is, as opposed to the app. */
export const PROJECT_MCP_DESCRIPTION =
  "Governed, typed datasets on ClickHouse, served by hypequery for one project.";
export const APP_WEBSITE_URL = "https://hypequery.com";
export const APP_DOCUMENTATION_URL = "https://hypequery.com/docs";

type Icon = {
  readonly src: string;
  readonly mimeType: string;
  readonly sizes: string[];
};

/** The brand mark, as `public/` serves it on the app origin (also the web manifest's). */
export function appIcons(cloudOrigin: string): Icon[] {
  const at = (path: string) => new URL(path, cloudOrigin).toString();
  return [
    { src: at("/hypequery-mark.svg"), mimeType: "image/svg+xml", sizes: ["any"] },
    { src: at("/icon-512.png"), mimeType: "image/png", sizes: ["512x512"] },
    { src: at("/icon-192.png"), mimeType: "image/png", sizes: ["192x192"] },
  ];
}

/**
 * MCP `Implementation`: what a server reports about itself on `initialize`.
 * The gateway adds `version`.
 */
export type ServerInfo = {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly websiteUrl: string;
  readonly icons?: Icon[];
};

/**
 * `serverInfo` for an MCP surface. Icons need the app origin they are served
 * from, so they are left out when it isn't configured.
 */
export function serverInfo(
  cloudOrigin: string | undefined,
  options: { readonly name?: string; readonly description?: string } = {},
): ServerInfo {
  return {
    name: options.name ?? APP_NAME,
    title: APP_TITLE,
    description: options.description ?? APP_DESCRIPTION,
    websiteUrl: APP_WEBSITE_URL,
    ...(cloudOrigin ? { icons: appIcons(cloudOrigin) } : {}),
  };
}

export type AppLegalLinks = {
  readonly privacyPolicyUrl?: string;
  readonly termsOfServiceUrl?: string;
};

function httpsUrl(raw: string | undefined): string | undefined {
  const value = raw?.trim();
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The privacy policy and terms of service, once they are published.
 * Unset, or not an https URL: not linked anywhere, rather than linking to a
 * page that doesn't exist.
 */
export function appLegalLinks(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): AppLegalLinks {
  const privacyPolicyUrl = httpsUrl(environment.HYPEQUERY_PRIVACY_POLICY_URL);
  const termsOfServiceUrl = httpsUrl(environment.HYPEQUERY_TERMS_URL);
  return {
    ...(privacyPolicyUrl ? { privacyPolicyUrl } : {}),
    ...(termsOfServiceUrl ? { termsOfServiceUrl } : {}),
  };
}

/** Why a legal link is unusable, for the server environment check. */
export function appLegalLinkProblems(
  environment: Readonly<Record<string, string | undefined>>,
): string[] {
  return (["HYPEQUERY_PRIVACY_POLICY_URL", "HYPEQUERY_TERMS_URL"] as const).flatMap((name) =>
    environment[name]?.trim() && !httpsUrl(environment[name])
      ? [`${name} must be an https URL.`]
      : [],
  );
}

/**
 * RFC 8414 fields for the authorization server's metadata: its documentation
 * and, once published, its policy and terms.
 */
export function authorizationServerListingMetadata(
  links: AppLegalLinks = appLegalLinks(),
): Record<string, string> {
  return {
    service_documentation: APP_DOCUMENTATION_URL,
    ...(links.privacyPolicyUrl ? { op_policy_uri: links.privacyPolicyUrl } : {}),
    ...(links.termsOfServiceUrl ? { op_tos_uri: links.termsOfServiceUrl } : {}),
  };
}

/** RFC 9728 fields for the connector's protected resource metadata. */
export function protectedResourceListingMetadata(
  links: AppLegalLinks = appLegalLinks(),
): Record<string, string> {
  return {
    resource_name: APP_TITLE,
    resource_documentation: APP_DOCUMENTATION_URL,
    ...(links.privacyPolicyUrl ? { resource_policy_uri: links.privacyPolicyUrl } : {}),
    ...(links.termsOfServiceUrl ? { resource_tos_uri: links.termsOfServiceUrl } : {}),
  };
}
