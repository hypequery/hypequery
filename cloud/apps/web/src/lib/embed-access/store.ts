import { and, asc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  embedAnalyses,
  embedMessageUsage,
  embedPermissionSets,
  embedTenants,
  embedSettings,
  embedThreads,
} from "@/db/schema";
import { isUniqueViolation } from "@/db/errors";
import { containsLikePattern } from "@/lib/db/like-pattern";
import { DEFAULT_TENANT_REGISTRATION } from "@/lib/embed-settings/store";
import type {
  EmbedPermissionSetInput,
  EmbedPermissionSetUpdate,
  EmbedTenantInput,
} from "./schemas";

/** A tenant key or permission set name already used in this project. */
export class EmbedAccessConflictError extends Error {}

const tenantColumns = {
  id: embedTenants.id,
  tenantKey: embedTenants.tenantKey,
  displayName: embedTenants.displayName,
  enabled: embedTenants.enabled,
  firstUse: embedTenants.firstUse,
  createdAt: embedTenants.createdAt,
  updatedAt: embedTenants.updatedAt,
};

const permissionSetColumns = {
  id: embedPermissionSets.id,
  name: embedPermissionSets.name,
  label: embedPermissionSets.label,
  datasets: embedPermissionSets.datasets,
  starterPrompts: embedPermissionSets.starterPrompts,
  allowExport: embedPermissionSets.allowExport,
  showQuery: embedPermissionSets.showQuery,
  modelTier: embedPermissionSets.modelTier,
  limits: embedPermissionSets.limits,
  revision: embedPermissionSets.revision,
  createdAt: embedPermissionSets.createdAt,
  updatedAt: embedPermissionSets.updatedAt,
};

export type EmbedPermissionSet = Awaited<ReturnType<typeof listEmbedPermissionSets>>[number];

async function conflictAware<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (isUniqueViolation(error)) throw new EmbedAccessConflictError();
    throw error;
  }
}

// -- tenants ----------------------------------------------------------------

/**
 * The one test of whether a tenant may be served: enabled and not removed.
 * Removing disables too, but nothing should depend on that.
 */
const servedTenant = () => and(eq(embedTenants.enabled, true), isNull(embedTenants.removedAt));

/** A tenant of the project by its id, unless an Admin removed it. */
function liveTenant(projectId: string, tenantId: string) {
  return and(
    eq(embedTenants.id, tenantId),
    eq(embedTenants.projectId, projectId),
    isNull(embedTenants.removedAt),
  );
}

/** A permission set of the project by its id. */
function permissionSetById(projectId: string, permissionSetId: string) {
  return and(
    eq(embedPermissionSets.id, permissionSetId),
    eq(embedPermissionSets.projectId, projectId),
  );
}

/** `servedTenant`, for a row already read. */
function isServedTenant(row: { readonly enabled: boolean; readonly removedAt: Date | null }) {
  return row.enabled && row.removedAt === null;
}

export async function listEmbedTenants(projectId: string) {
  return db
    .select(tenantColumns)
    .from(embedTenants)
    .where(and(eq(embedTenants.projectId, projectId), isNull(embedTenants.removedAt)))
    .orderBy(asc(embedTenants.tenantKey));
}

/**
 * Enabled tenants whose key or name contains `search`, for the MCP consent
 * picker. Bounded, so a large registry is searched, not listed.
 */
export async function searchEnabledEmbedTenants(projectId: string, search: string, limit = 50) {
  const term = search.trim();
  return db
    .select({ tenantKey: embedTenants.tenantKey, displayName: embedTenants.displayName })
    .from(embedTenants)
    .where(
      and(
        eq(embedTenants.projectId, projectId),
        servedTenant(),
        term
          ? or(
              ilike(embedTenants.tenantKey, containsLikePattern(term)),
              ilike(embedTenants.displayName, containsLikePattern(term)),
            )
          : undefined,
      ),
    )
    .orderBy(asc(embedTenants.displayName), asc(embedTenants.tenantKey))
    .limit(limit);
}

/** Which of `tenantKeys` are registered, enabled and not removed in the project. */
export async function enabledEmbedTenantKeys(
  projectId: string,
  tenantKeys: readonly string[],
): Promise<ReadonlySet<string>> {
  if (tenantKeys.length === 0) return new Set();
  const rows = await db
    .select({ tenantKey: embedTenants.tenantKey })
    .from(embedTenants)
    .where(
      and(
        eq(embedTenants.projectId, projectId),
        inArray(embedTenants.tenantKey, [...tenantKeys]),
        servedTenant(),
      ),
    );
  return new Set(rows.map((row) => row.tenantKey));
}

/** Adds a tenant, or brings back one an Admin removed; a live one with that key conflicts. */
export async function createEmbedTenant(projectId: string, input: EmbedTenantInput) {
  const [created] = await db
    .insert(embedTenants)
    .values({ projectId, ...input })
    .onConflictDoUpdate({
      target: [embedTenants.projectId, embedTenants.tenantKey],
      set: {
        displayName: sql`excluded.display_name`,
        enabled: sql`excluded.enabled`,
        firstUse: false,
        removedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      setWhere: sql`${embedTenants.removedAt} IS NOT NULL`,
    })
    .returning(tenantColumns);
  if (!created) throw new EmbedAccessConflictError();
  return created;
}

export async function updateEmbedTenant(
  projectId: string,
  tenantId: string,
  patch: { readonly displayName?: string; readonly enabled?: boolean },
) {
  const [updated] = await db
    .update(embedTenants)
    .set({ ...patch, updatedAt: new Date() })
    .where(liveTenant(projectId, tenantId))
    .returning(tenantColumns);
  return updated ?? null;
}

/** A live tenant's key, by its id in the project. */
/** One live tenant of the project by its id, for its page in Settings › Customer access › Customers; null when absent. */
export async function readEmbedTenant(projectId: string, tenantId: string) {
  const [row] = await db
    .select(tenantColumns)
    .from(embedTenants)
    .where(liveTenant(projectId, tenantId))
    .limit(1);
  return row ?? null;
}

export async function readEmbedTenantKey(projectId: string, tenantId: string) {
  const [row] = await db
    .select({ tenantKey: embedTenants.tenantKey })
    .from(embedTenants)
    .where(liveTenant(projectId, tenantId))
    .limit(1);
  return row?.tenantKey ?? null;
}

/**
 * Removes a tenant from the list. It's kept as a disabled tombstone, so first
 * use can't register it again; only an Admin or a sync brings it back.
 */
export async function deleteEmbedTenant(projectId: string, tenantId: string) {
  const now = new Date();
  const removed = await db
    .update(embedTenants)
    // The customer's context note goes with it (decision 0024), so adding the key back later starts blank.
    .set({ enabled: false, removedAt: now, contextNote: null, updatedAt: now })
    .where(liveTenant(projectId, tenantId))
    .returning({ id: embedTenants.id });
  return removed.length > 0;
}

/**
 * Deletes what a removed tenant's end users left in the app
 * (docs/data-retention.md): their chat threads (messages cascade), daily
 * message counters and saved analyses (versions cascade). The tenant's
 * tokens are refused once it is removed, so nothing reads these again; an
 * Admin who adds it back starts it empty. Request logs keep their seven
 * days, and the usage ledger and token counters, which hold no end-user
 * content, keep theirs. Idempotent, so a removal interrupted part-way is
 * finished by removing again or by the next sweep.
 */
export async function deleteEmbedTenantEndUserData(projectId: string, tenantKey: string) {
  const threads = await db
    .delete(embedThreads)
    .where(and(eq(embedThreads.projectId, projectId), eq(embedThreads.tenantKey, tenantKey)))
    .returning({ id: embedThreads.id });
  const analyses = await db
    .delete(embedAnalyses)
    .where(and(eq(embedAnalyses.projectId, projectId), eq(embedAnalyses.tenantKey, tenantKey)))
    .returning({ id: embedAnalyses.id });
  await db
    .delete(embedMessageUsage)
    .where(
      and(eq(embedMessageUsage.projectId, projectId), eq(embedMessageUsage.tenantKey, tenantKey)),
    );
  return { threads: threads.length, analyses: analyses.length };
}

/**
 * Upserts a customer backend's tenant list by key. Tenants not in the list are
 * left as they are, and a tenant sent without `enabled` keeps its state, so a
 * routine sync never re-enables one an Admin disabled, nor disables anyone by
 * omission. Only an explicit `enabled` changes it.
 *
 * Also returns the keys of every tenant in the list that is disabled after
 * it, for the caller to end their MCP sign-ins (`syncTenants`).
 */
export async function syncEmbedTenants(
  projectId: string,
  tenants: readonly { readonly id: string; readonly name: string; readonly enabled?: boolean }[],
) {
  const now = new Date();
  const upsert = async (
    batch: readonly { readonly id: string; readonly name: string; readonly enabled?: boolean }[],
    setEnabled: boolean,
  ) => {
    if (batch.length === 0) return [];
    return (
      db
        .insert(embedTenants)
        .values(
          batch.map((tenant) => ({
            projectId,
            tenantKey: tenant.id,
            displayName: tenant.name,
            enabled: tenant.enabled ?? true,
          })),
        )
        .onConflictDoUpdate({
          target: [embedTenants.projectId, embedTenants.tenantKey],
          set: {
            displayName: sql`excluded.display_name`,
            // A removed tenant comes back as the sync sends it, as if new.
            enabled: setEnabled
              ? sql`excluded.enabled`
              : sql`CASE WHEN ${embedTenants.removedAt} IS NULL THEN ${embedTenants.enabled} ELSE excluded.enabled END`,
            removedAt: null,
            // Named by the customer's backend, so no longer a first-use registration
            // (and no longer counted against the first-use cap).
            firstUse: false,
            updatedAt: now,
          },
        })
        // `xmax = 0` holds only for rows this statement inserted rather than updated.
        .returning({
          inserted: sql<boolean>`(xmax = 0)`,
          tenantKey: embedTenants.tenantKey,
          enabled: embedTenants.enabled,
        })
    );
  };
  // Two idempotent statements, not a transaction (the HTTP driver has none):
  // a sync interrupted between them is completed by sending it again.
  const rows = [
    ...(await upsert(
      tenants.filter((tenant) => tenant.enabled !== undefined),
      true,
    )),
    ...(await upsert(
      tenants.filter((tenant) => tenant.enabled === undefined),
      false,
    )),
  ];
  const created = rows.filter((row) => row.inserted).length;
  return {
    created,
    updated: rows.length - created,
    disabled: rows.filter((row) => !row.enabled).map((row) => row.tenantKey),
  };
}

// -- permission sets ----------------------------------------------------------

export async function listEmbedPermissionSets(projectId: string) {
  return db
    .select(permissionSetColumns)
    .from(embedPermissionSets)
    .where(eq(embedPermissionSets.projectId, projectId))
    .orderBy(asc(embedPermissionSets.name));
}

export async function readEmbedPermissionSet(projectId: string, permissionSetId: string) {
  const [row] = await db
    .select(permissionSetColumns)
    .from(embedPermissionSets)
    .where(permissionSetById(projectId, permissionSetId))
    .limit(1);
  return row ?? null;
}

export async function findEmbedPermissionSetByName(projectId: string, name: string) {
  const [row] = await db
    .select(permissionSetColumns)
    .from(embedPermissionSets)
    .where(and(eq(embedPermissionSets.name, name), eq(embedPermissionSets.projectId, projectId)))
    .limit(1);
  return row ?? null;
}

export async function createEmbedPermissionSet(projectId: string, input: EmbedPermissionSetInput) {
  const [created] = await conflictAware(() =>
    db
      .insert(embedPermissionSets)
      .values({ projectId, ...input })
      .returning(permissionSetColumns),
  );
  return created!;
}

/**
 * Replaces a permission set if it is still at `expectedRevision`. Returns
 * `"stale"` when someone else saved first, so neither edit is silently lost.
 */
export async function updateEmbedPermissionSet(
  projectId: string,
  permissionSetId: string,
  { expectedRevision, ...update }: EmbedPermissionSetUpdate,
) {
  const [updated] = await db
    .update(embedPermissionSets)
    .set({
      ...update,
      revision: sql`${embedPermissionSets.revision} + 1`,
      updatedAt: new Date(),
    })
    .where(
      and(
        permissionSetById(projectId, permissionSetId),
        eq(embedPermissionSets.revision, expectedRevision),
      ),
    )
    .returning(permissionSetColumns);
  if (updated) return updated;
  return (await readEmbedPermissionSet(projectId, permissionSetId)) ? ("stale" as const) : null;
}

export async function deleteEmbedPermissionSet(projectId: string, permissionSetId: string) {
  const deleted = await db
    .delete(embedPermissionSets)
    .where(permissionSetById(projectId, permissionSetId))
    .returning({ id: embedPermissionSets.id });
  return deleted.length > 0;
}

// -- the gateway's view -------------------------------------------------------

/**
 * What an embed token's tenant and permission set resolve to now, or null if
 * either is gone or the tenant is disabled. Read on every request, so
 * disabling a tenant or deleting a set takes effect on the next one.
 */
export async function readEmbedGrant(
  projectId: string,
  tenantKey: string,
  permissionSetId: string,
) {
  const [row] = await db
    .select({
      tenantKey: embedTenants.tenantKey,
      // Only what the gateway needs on every request.
      permissionSet: {
        id: embedPermissionSets.id,
        name: embedPermissionSets.name,
        datasets: embedPermissionSets.datasets,
      },
    })
    .from(embedTenants)
    .innerJoin(
      embedPermissionSets,
      and(
        eq(embedPermissionSets.projectId, embedTenants.projectId),
        eq(embedPermissionSets.id, permissionSetId),
      ),
    )
    .where(
      and(
        eq(embedTenants.projectId, projectId),
        eq(embedTenants.tenantKey, tenantKey),
        servedTenant(),
      ),
    )
    .limit(1);
  return row ?? null;
}

export type EmbedGrant = NonNullable<Awaited<ReturnType<typeof readEmbedGrant>>>;

/** First-use tenants one project may gather; beyond it, customers must be added. */
export const MAX_FIRST_USE_TENANTS = 10_000;

/**
 * Registers a tenant the first time a verified token names it. Called
 * only when the token's grant was not found, and one statement checks the
 * rest: the project accepts unlisted customers, the token's permission set
 * exists there, and the project is under its first-use cap. An existing
 * tenant (disabled or removed included) is left exactly as it is.
 */
export async function registerTenantOnFirstUse(
  projectId: string,
  tenantKey: string,
  permissionSetId: string,
) {
  await db.execute(sql`
    INSERT INTO ${embedTenants} (id, project_id, tenant_key, display_name, enabled, first_use)
    SELECT gen_random_uuid()::text, ${projectId}, ${tenantKey}, left(${tenantKey}, 120), true, true
    WHERE COALESCE(
        (SELECT ${embedSettings.tenantRegistration} FROM ${embedSettings}
          WHERE ${embedSettings.projectId} = ${projectId}),
        'automatic'
      ) = 'automatic'
      AND EXISTS (
        SELECT 1 FROM ${embedPermissionSets}
        WHERE ${embedPermissionSets.projectId} = ${projectId}
          AND ${embedPermissionSets.id} = ${permissionSetId}
      )
      AND (
        SELECT count(*) FROM ${embedTenants}
        WHERE ${embedTenants.projectId} = ${projectId} AND ${embedTenants.firstUse}
      ) < ${MAX_FIRST_USE_TENANTS}
    ON CONFLICT (project_id, tenant_key) DO NOTHING
  `);
}

/** Whether a tenant is registered, enabled and not removed; minting refuses any other. */
export async function isEmbedTenantEnabled(projectId: string, tenantKey: string) {
  const [row] = await db
    .select({ id: embedTenants.id })
    .from(embedTenants)
    .where(
      and(
        eq(embedTenants.projectId, projectId),
        eq(embedTenants.tenantKey, tenantKey),
        servedTenant(),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/**
 * A tenant by key, removed ones included (they stay as disabled tombstones),
 * so a check can tell "disabled" from "never registered".
 */
export async function findEmbedTenant(projectId: string, tenantKey: string) {
  const [row] = await db
    .select({ enabled: embedTenants.enabled, removedAt: embedTenants.removedAt })
    .from(embedTenants)
    .where(and(eq(embedTenants.projectId, projectId), eq(embedTenants.tenantKey, tenantKey)))
    .limit(1);
  return row ? { enabled: isServedTenant(row) } : null;
}

/**
 * Why a verified token found no grant: the customer is disabled or
 * removed, isn't registered (and this project only takes registered ones, or
 * its first-use cap is full), or the token's permission set is gone. Every
 * read is scoped to the token's own project, so a tenant key that exists in
 * another organisation's project reads exactly like one that exists nowhere.
 * Only runs on a refusal, never on the request path that succeeds.
 */
export async function diagnoseEmbedGrantMiss(
  projectId: string,
  tenantKey: string,
  permissionSetId: string,
): Promise<
  | "HQ_CLOUD_ACCESS_TENANT_DISABLED"
  | "HQ_CLOUD_ACCESS_TENANT_NOT_REGISTERED"
  | "HQ_CLOUD_ACCESS_TENANT_LIMIT_REACHED"
  | "HQ_CLOUD_ACCESS_PERMISSION_SET_MISSING"
> {
  const [tenant, [permissionSet], [settings], [firstUse]] = await Promise.all([
    findEmbedTenant(projectId, tenantKey),
    db
      .select({ id: embedPermissionSets.id })
      .from(embedPermissionSets)
      .where(permissionSetById(projectId, permissionSetId))
      .limit(1),
    db
      .select({ tenantRegistration: embedSettings.tenantRegistration })
      .from(embedSettings)
      .where(eq(embedSettings.projectId, projectId))
      .limit(1),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(embedTenants)
      .where(and(eq(embedTenants.projectId, projectId), eq(embedTenants.firstUse, true))),
  ]);
  if (tenant && !tenant.enabled) return "HQ_CLOUD_ACCESS_TENANT_DISABLED";
  if (!permissionSet) return "HQ_CLOUD_ACCESS_PERMISSION_SET_MISSING";
  if (tenant) return "HQ_CLOUD_ACCESS_PERMISSION_SET_MISSING";
  if ((settings?.tenantRegistration ?? DEFAULT_TENANT_REGISTRATION) === "automatic") {
    return (firstUse?.count ?? 0) >= MAX_FIRST_USE_TENANTS
      ? "HQ_CLOUD_ACCESS_TENANT_LIMIT_REACHED"
      : "HQ_CLOUD_ACCESS_TENANT_NOT_REGISTERED";
  }
  return "HQ_CLOUD_ACCESS_TENANT_NOT_REGISTERED";
}
