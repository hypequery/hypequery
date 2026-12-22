import { z } from "zod";

/**
 * How a project appears to its customers in the hypequery app
 * (decision 0019 §13). Admins opt in under Customer access with a display
 * name and, optionally, the email domains their customers' users sign in
 * with. Pure validation; the store is `listing-store.ts`.
 */

export const DISPLAY_NAME_MIN = 3;
export const DISPLAY_NAME_MAX = 80;
export const MAX_DISCOVERY_DOMAINS = 20;

/**
 * Public mailbox providers. Anyone can have an address at one, so a domain
 * here would route strangers to a company's sign-in: they are refused as
 * discovery domains, and a customer typing such an address is asked for a
 * work email instead.
 */
export const PUBLIC_EMAIL_DOMAINS: ReadonlySet<string> = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "hotmail.co.uk",
  "hotmail.fr",
  "live.com",
  "live.co.uk",
  "msn.com",
  "yahoo.com",
  "yahoo.co.uk",
  "yahoo.fr",
  "ymail.com",
  "rocketmail.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "aol.com",
  "proton.me",
  "protonmail.com",
  "pm.me",
  "gmx.com",
  "gmx.de",
  "gmx.net",
  "web.de",
  "mail.com",
  "zoho.com",
  "yandex.com",
  "yandex.ru",
  "mail.ru",
  "hey.com",
  "fastmail.com",
  "tutanota.com",
  "tuta.io",
  "qq.com",
  "163.com",
  "126.com",
  "naver.com",
  "hypequery.com",
  "hypequery.app",
]);

const HOSTNAME =
  /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

/** Whether a lowercased domain is a public mailbox provider's (or hypequery's own). */
export function isPublicEmailDomain(domain: string): boolean {
  return PUBLIC_EMAIL_DOMAINS.has(domain);
}

export type DomainCheck =
  | { readonly ok: true; readonly domain: string }
  | { readonly ok: false; readonly reason: "invalid" | "public" };

/** A discovery domain as an Admin typed it: trimmed, lowercased, `@` and a final dot dropped. */
export function normalizeDiscoveryDomain(raw: string): DomainCheck {
  const domain = raw.trim().toLowerCase().replace(/^@/, "").replace(/\.$/, "");
  if (!HOSTNAME.test(domain)) return { ok: false, reason: "invalid" };
  if (isPublicEmailDomain(domain)) return { ok: false, reason: "public" };
  return { ok: true, domain };
}

/** The domain of an email address, lowercased, or null when it isn't one. */
export function emailDomain(email: string): string | null {
  const trimmed = email.trim().toLowerCase();
  if (trimmed.length > 320) return null;
  const at = trimmed.lastIndexOf("@");
  if (at < 1) return null;
  const domain = trimmed.slice(at + 1);
  return HOSTNAME.test(domain) ? domain : null;
}

export const customerAppListingFieldsSchema = z.object({
  enabled: z.boolean().describe("Customers can find this company in the hypequery app."),
  displayName: z
    .string()
    .trim()
    .min(DISPLAY_NAME_MIN)
    .max(DISPLAY_NAME_MAX)
    .describe("The company name customers search for and see."),
  discoveryDomains: z
    .array(z.string().max(253))
    .max(MAX_DISCOVERY_DOMAINS)
    .default([])
    .describe("Email domains of your customers' users, such as acme.com. No webmail."),
  expectedRevision: z
    .number()
    .int()
    .min(0)
    .describe("From customerApp.get; 0 before the first save."),
});

export type CustomerAppListingInput = z.output<typeof customerAppListingFieldsSchema>;

export type DomainIssue = { readonly domain: string; readonly reason: "invalid" | "public" };

/** Normalised, de-duplicated domains, or what is wrong with them. */
export function checkDiscoveryDomains(
  raw: readonly string[],
):
  | { readonly ok: true; readonly domains: string[] }
  | { readonly ok: false; readonly issues: DomainIssue[] } {
  const domains: string[] = [];
  const issues: DomainIssue[] = [];
  for (const value of raw) {
    const checked = normalizeDiscoveryDomain(value);
    if (!checked.ok) issues.push({ domain: value, reason: checked.reason });
    else if (!domains.includes(checked.domain)) domains.push(checked.domain);
  }
  return issues.length ? { ok: false, issues } : { ok: true, domains };
}

/** A display name as listings compare them: trimmed, whitespace collapsed, lowercased. */
export function comparableDisplayName(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

/** What another organisation's listed company already uses. */
export type ListingConflict = {
  readonly displayName: boolean;
  readonly domains: readonly string[];
};

/** One message per field a listing can't use because another company's listing has it. */
export function listingConflictIssues(
  conflict: ListingConflict,
): { readonly path: "displayName" | "discoveryDomains"; readonly message: string }[] {
  return [
    ...(conflict.displayName
      ? [
          {
            path: "displayName" as const,
            message:
              "Another company is already listed in the hypequery app under this name. Choose a name that tells yours apart.",
          },
        ]
      : []),
    ...conflict.domains.map((domain) => ({
      path: "discoveryDomains" as const,
      message: `${domain} is already a discovery domain of another company's listing. Remove it, or contact hypequery support if it is yours.`,
    })),
  ];
}

export function domainIssueMessage(issue: DomainIssue): string {
  return issue.reason === "public"
    ? `${issue.domain} is a public email provider; anyone can have an address there.`
    : `${issue.domain} isn't a domain name, such as acme.com.`;
}
