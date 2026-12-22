import { and, asc, desc, eq, sql } from "drizzle-orm";

import { db } from "@/db";
import { customerAppListings, projects } from "@/db/schema";
import { customerEndpointOrigin } from "@/lib/endpoints/customer-host";
import { DISPLAY_NAME_MAX, DISPLAY_NAME_MIN, emailDomain, isPublicEmailDomain } from "./listing";

/**
 * How a customer finds the company whose data they want, in the
 * hypequery app (decision 0019 §13). By work email
 * domain first; failing that, by the start of the company's display name.
 *
 * Only companies whose Admin opted in and whose customer sign-in is set up
 * are ever returned. An unlisted company and one that doesn't exist get the
 * same answer, an empty list, so discovery can't be used to learn who uses
 * hypequery.
 */

/** At most this many companies per answer. */
export const MAX_DISCOVERY_RESULTS = 5;

/**
 * A listed company as a customer sees it. `host` is the company's customer
 * origin, where its sign-in and consent screen are served: display names are
 * the Admin's own words and not verified, so the host is what tells two
 * similarly named companies apart, and it matches what the next screen shows.
 */
export type ListedCompany = {
  readonly id: string;
  readonly displayName: string;
  readonly host: string;
};

export type DiscoveryHint =
  /** A public mailbox: it says nothing about the company; ask for a work email. */
  | "public-email"
  | "invalid-email"
  /** Fewer than three characters of a name. */
  | "too-short";

export type DiscoveryResult = {
  readonly companies: readonly ListedCompany[];
  readonly hint: DiscoveryHint | null;
};

/** Listed, with customer sign-in configured: the only listings anyone can see. */
function discoverable() {
  return and(
    eq(customerAppListings.enabled, true),
    sql`EXISTS (
      SELECT 1 FROM embed_oidc_client o
      JOIN embed_jwt_issuer i ON i.id = o.jwt_issuer_id AND i.project_id = o.project_id
      WHERE o.project_id = ${customerAppListings.projectId}
    )`,
  );
}

const listed = {
  id: customerAppListings.id,
  displayName: customerAppListings.displayName,
  endpointSlug: projects.endpointSlug,
};

/** The customer origin's host for a project's endpoint slug. */
export function customerOriginHost(endpointSlug: string): string {
  return new URL(customerEndpointOrigin(endpointSlug)).host;
}

function toListedCompanies(
  rows: readonly { id: string; displayName: string; endpointSlug: string }[],
): ListedCompany[] {
  return rows.map((row) => ({
    id: row.id,
    displayName: row.displayName,
    host: customerOriginHost(row.endpointSlug),
  }));
}

export async function findListedCompaniesByDomain(domain: string): Promise<ListedCompany[]> {
  const rows = await db
    .select(listed)
    .from(customerAppListings)
    .innerJoin(projects, eq(projects.id, customerAppListings.projectId))
    .where(
      and(
        discoverable(),
        sql`${customerAppListings.discoveryDomains} @> jsonb_build_array(${domain}::text)`,
      ),
    )
    .orderBy(asc(customerAppListings.displayName), asc(customerAppListings.id))
    .limit(MAX_DISCOVERY_RESULTS);
  return toListedCompanies(rows);
}

/** `%`, `_` and `\` match literally. */
function likePrefix(value: string): string {
  return `${value.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;
}

/** Exact or prefix matches on the display name, case-insensitive; exact first. */
export async function findListedCompaniesByName(name: string): Promise<ListedCompany[]> {
  const lowered = sql`lower(${customerAppListings.displayName})`;
  const rows = await db
    .select(listed)
    .from(customerAppListings)
    .innerJoin(projects, eq(projects.id, customerAppListings.projectId))
    .where(and(discoverable(), sql`${lowered} LIKE ${likePrefix(name)} ESCAPE '\\'`))
    .orderBy(
      desc(sql`${lowered} = ${name}`),
      asc(customerAppListings.displayName),
      asc(customerAppListings.id),
    )
    .limit(MAX_DISCOVERY_RESULTS);
  return toListedCompanies(rows);
}

/** Whitespace collapsed and lowercased, as names are compared. */
export function normalizeCompanyQuery(raw: string): string {
  return raw.trim().replace(/\s+/g, " ").toLowerCase();
}

export type DiscoveryQuery = { readonly email: string } | { readonly name: string };

export interface DiscoveryDependencies {
  readonly byDomain?: typeof findListedCompaniesByDomain;
  readonly byName?: typeof findListedCompaniesByName;
}

export async function discoverCompanies(
  query: DiscoveryQuery,
  dependencies: DiscoveryDependencies = {},
): Promise<DiscoveryResult> {
  if ("email" in query) {
    const domain = emailDomain(query.email);
    if (domain === null) return { companies: [], hint: "invalid-email" };
    if (isPublicEmailDomain(domain)) return { companies: [], hint: "public-email" };
    const companies = await (dependencies.byDomain ?? findListedCompaniesByDomain)(domain);
    return { companies, hint: null };
  }
  const name = normalizeCompanyQuery(query.name);
  if (name.length < DISPLAY_NAME_MIN) return { companies: [], hint: "too-short" };
  if (name.length > DISPLAY_NAME_MAX) return { companies: [], hint: null };
  const companies = await (dependencies.byName ?? findListedCompaniesByName)(name);
  return { companies, hint: null };
}

const LISTING_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The project behind a company a customer chose, only while it is still
 * discoverable: unlisting stops new sign-ins from the app at once.
 */
export async function resolveListedCompany(listingId: string) {
  if (!LISTING_ID.test(listingId)) return null;
  const [row] = await db
    .select({
      projectId: projects.id,
      protocolName: projects.protocolName,
      endpointSlug: projects.endpointSlug,
      displayName: customerAppListings.displayName,
    })
    .from(customerAppListings)
    .innerJoin(projects, eq(projects.id, customerAppListings.projectId))
    .where(and(eq(customerAppListings.id, listingId), discoverable()))
    .limit(1);
  return row ?? null;
}
