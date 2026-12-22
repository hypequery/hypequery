import { and, eq, sql, type SQL } from "drizzle-orm";

import { db } from "@/db";
import { customerAppListings, projects } from "@/db/schema";
import { userActor } from "@/lib/audit/events";
import { atomically, auditEventForProject } from "@/lib/audit/store";
import { readEmbedOidcClient } from "@/lib/tenant-mcp/oidc-client-store";
import {
  checkDiscoveryDomains,
  comparableDisplayName,
  type CustomerAppListingInput,
  type DomainIssue,
  type ListingConflict,
} from "./listing";

const columns = {
  enabled: customerAppListings.enabled,
  displayName: customerAppListings.displayName,
  discoveryDomains: customerAppListings.discoveryDomains,
  revision: customerAppListings.revision,
  updatedAt: customerAppListings.updatedAt,
};

export type CustomerAppListing = {
  readonly enabled: boolean;
  readonly displayName: string;
  readonly discoveryDomains: readonly string[];
  readonly revision: number;
  readonly updatedAt: Date;
};

/** The project's listing in the hypequery app, or null before any save (unlisted). */
export async function readCustomerAppListing(
  projectId: string,
): Promise<CustomerAppListing | null> {
  const [row] = await db
    .select(columns)
    .from(customerAppListings)
    .where(eq(customerAppListings.projectId, projectId))
    .limit(1);
  return row ?? null;
}

export type SaveCustomerAppListingResult =
  | { readonly status: "saved"; readonly listing: CustomerAppListing }
  | { readonly status: "stale" }
  | { readonly status: "invalid-domains"; readonly issues: readonly DomainIssue[] }
  /** Listing a company whose customers have nowhere to sign in would be a dead end. */
  | { readonly status: "sign-in-required" }
  /** Another organisation's listing already uses this name or one of these domains. */
  | ({ readonly status: "taken" } & ListingConflict);

/** The organisation that owns a project, as a subquery. */
const organizationOf = (projectId: string) =>
  sql`(SELECT mine.organization_id FROM project mine WHERE mine.id = ${projectId})`;

/** `display_name` of listing `o`, as names are compared: lowercased, whitespace collapsed. */
const COMPARABLE_NAME = sql`lower(regexp_replace(btrim(o.display_name), '\\s+', ' ', 'g'))`;

/**
 * Whether a listed company of another organisation already uses this display
 * name (case-insensitively) or any of these discovery domains. Only listings
 * that are on count: an unlisted row claims nothing. An organisation's own
 * projects may share a name and domains.
 */
function claimedElsewhere(projectId: string, name: string, domains: readonly string[]): SQL {
  const domain = domains.length
    ? sql`OR jsonb_exists_any(o.discovery_domains_json, ARRAY[${sql.join(
        domains.map((value) => sql`${value}`),
        sql`, `,
      )}]::text[])`
    : sql``;
  return sql`EXISTS (
    SELECT 1 FROM customer_app_listing o
    JOIN project op ON op.id = o.project_id
    WHERE o.enabled
      AND op.organization_id <> ${organizationOf(projectId)}
      AND (${COMPARABLE_NAME} = ${comparableDisplayName(name)} ${domain})
  )`;
}

/** What of this name and these domains other organisations' listed companies already use. */
export async function findListingConflict(
  projectId: string,
  name: string,
  domains: readonly string[],
): Promise<ListingConflict | null> {
  const others = await db
    .select({
      displayName: customerAppListings.displayName,
      discoveryDomains: customerAppListings.discoveryDomains,
    })
    .from(customerAppListings)
    .innerJoin(projects, eq(projects.id, customerAppListings.projectId))
    .where(
      and(
        eq(customerAppListings.enabled, true),
        sql`${projects.organizationId} <> ${organizationOf(projectId)}`,
        sql`(lower(regexp_replace(btrim(${customerAppListings.displayName}), '\\s+', ' ', 'g')) = ${comparableDisplayName(
          name,
        )} OR ${
          domains.length
            ? sql`jsonb_exists_any(${customerAppListings.discoveryDomains}, ARRAY[${sql.join(
                domains.map((value) => sql`${value}`),
                sql`, `,
              )}]::text[])`
            : sql`false`
        })`,
      ),
    )
    .limit(50);
  const wanted = comparableDisplayName(name);
  const displayName = others.some((other) => comparableDisplayName(other.displayName) === wanted);
  const taken = domains.filter((domain) =>
    others.some((other) => other.discoveryDomains.includes(domain)),
  );
  return displayName || taken.length ? { displayName, domains: taken } : null;
}

/**
 * Creates or replaces the listing at `expectedRevision` (0 before the first
 * save), audited in the same transaction. Turning it off ends discovery and
 * new sign-ins from the app only: grants already issued keep working until an
 * Admin revokes them (0019 §13).
 */
export async function saveCustomerAppListing(
  projectId: string,
  input: CustomerAppListingInput,
  actorUserId: string,
  now = new Date(),
): Promise<SaveCustomerAppListingResult> {
  const checked = checkDiscoveryDomains(input.discoveryDomains);
  if (!checked.ok) return { status: "invalid-domains", issues: checked.issues };
  if (input.enabled && !(await readEmbedOidcClient(projectId))) {
    return { status: "sign-in-required" };
  }
  const values = {
    enabled: input.enabled,
    displayName: input.displayName.trim(),
    discoveryDomains: checked.domains,
    updatedByUserId: actorUserId,
    updatedAt: now,
  };
  // A name or domain another organisation's listed company already uses would
  // put two indistinguishable companies in front of a customer, one of which
  // sends them to a stranger's login. Read first, to say what is taken; then
  // the write below checks again in its own statement. Whether the Admin owns
  // a domain is NOT verified (open decision: DNS TXT or manual approval).
  const taken = (name: string, domains: readonly string[]) =>
    findListingConflict(projectId, name, domains);
  if (input.enabled) {
    const conflict = await taken(values.displayName, values.discoveryDomains);
    if (conflict) return { status: "taken", ...conflict };
  }
  // The same check inside the write, so a listing that appeared since the read
  // above still refuses this one. It is not a constraint: two organisations
  // saving the same name or domain at the same moment can each pass, because
  // neither statement sees the other's uncommitted row. Closing that needs a
  // unique index (and one row per domain), which is a migration.
  const free = sql`NOT ${claimedElsewhere(projectId, values.displayName, values.discoveryDomains)}`;
  const audit = (executor: Parameters<Parameters<typeof atomically>[0]>[0]) =>
    executor.execute(
      auditEventForProject({
        projectId,
        actor: userActor(actorUserId),
        action: "customer_app.listing_changed",
        targetType: "customer_app_listing",
        targetId: projectId,
        metadata: {
          enabled: values.enabled,
          displayName: values.displayName,
          discoveryDomains: values.discoveryDomains,
        },
        createdAt: now,
        // Only when the change itself was written.
        onlyIf: sql`EXISTS (
          SELECT 1 FROM customer_app_listing l
          WHERE l.project_id = ${projectId} AND l.updated_at = ${now.toISOString()}::timestamptz
            AND l.enabled = ${values.enabled}
        )`,
      }),
    );

  const rows = await atomically((executor) => [
    input.expectedRevision === 0
      ? executor
          .insert(customerAppListings)
          // An insert has no WHERE: a first save that lost the race is stored
          // not listed, which claims nothing, and reported as taken below.
          .values({
            projectId,
            ...values,
            ...(input.enabled ? { enabled: sql<boolean>`${free}` } : {}),
          })
          .onConflictDoNothing({ target: customerAppListings.projectId })
          .returning(columns)
      : executor
          .update(customerAppListings)
          .set({ ...values, revision: sql`${customerAppListings.revision} + 1` })
          .where(
            and(
              eq(customerAppListings.projectId, projectId),
              eq(customerAppListings.revision, input.expectedRevision),
              ...(input.enabled ? [free] : []),
            ),
          )
          .returning(columns),
    audit(executor),
  ]);
  const listing = rows[0];
  if (listing && listing.enabled === input.enabled) return { status: "saved", listing };
  // Nothing written, or written unlisted: stale, unless the name or a domain
  // was claimed between the read and the write.
  if (input.enabled) {
    const conflict = await taken(values.displayName, values.discoveryDomains);
    if (conflict) return { status: "taken", ...conflict };
  }
  return { status: "stale" };
}
