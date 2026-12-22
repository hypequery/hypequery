import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { db } from "@/db";
import { embedSettings, embedTenants } from "@/db/schema";
import type { CustomerContextNotes } from "./prompt";

/**
 * Storage for the provider-written context notes (decision 0024).
 * Callers pass notes already through `sanitizeContextNote`; null clears one.
 * Who may call these (`embed:manage`) is the route's check.
 */

/** The project's all-customers note, or null. */
export async function readAllCustomersNote(projectId: string): Promise<string | null> {
  const [row] = await db
    .select({ note: embedSettings.allCustomersContextNote })
    .from(embedSettings)
    .where(eq(embedSettings.projectId, projectId))
    .limit(1);
  return row?.note ?? null;
}

/** Sets or clears the project's all-customers note. The settings revision is untouched. */
export async function writeAllCustomersNote(projectId: string, note: string | null) {
  await db
    .insert(embedSettings)
    .values({ projectId, allCustomersContextNote: note })
    .onConflictDoUpdate({
      target: embedSettings.projectId,
      set: { allCustomersContextNote: note },
    });
}

/** The ids of the project's live tenants that have a note, for the Context page's list. */
export async function listTenantIdsWithNotes(projectId: string): Promise<string[]> {
  const rows = await db
    .select({ id: embedTenants.id })
    .from(embedTenants)
    .where(
      and(
        eq(embedTenants.projectId, projectId),
        isNull(embedTenants.removedAt),
        isNotNull(embedTenants.contextNote),
      ),
    );
  return rows.map((row) => row.id);
}

/** A live tenant's note by its id in the project; undefined when there is no such tenant. */
export async function readTenantNote(
  projectId: string,
  tenantId: string,
): Promise<string | null | undefined> {
  const [row] = await db
    .select({ note: embedTenants.contextNote })
    .from(embedTenants)
    .where(liveTenantById(projectId, tenantId))
    .limit(1);
  return row ? row.note : undefined;
}

/** Sets or clears a live tenant's note; false when the project has no such tenant. */
export async function writeTenantNote(
  projectId: string,
  tenantId: string,
  note: string | null,
): Promise<boolean> {
  const written = await db
    .update(embedTenants)
    .set({ contextNote: note, updatedAt: new Date() })
    .where(liveTenantById(projectId, tenantId))
    .returning({ id: embedTenants.id });
  return written.length > 0;
}

/**
 * The two layers an embedded chat turn carries: the project's all-customers
 * note and the note of the one tenant named, which the caller takes from the
 * verified end-user token, never from the request. No other tenant's row is
 * read.
 */
export async function readCustomerContext(owner: {
  readonly projectId: string;
  readonly tenantKey: string;
}): Promise<CustomerContextNotes> {
  const [allCustomers, [tenant]] = await Promise.all([
    readAllCustomersNote(owner.projectId),
    db
      .select({ note: embedTenants.contextNote })
      .from(embedTenants)
      .where(
        and(
          eq(embedTenants.projectId, owner.projectId),
          eq(embedTenants.tenantKey, owner.tenantKey),
          isNull(embedTenants.removedAt),
        ),
      )
      .limit(1),
  ]);
  return { allCustomers, customer: tenant?.note ?? null };
}

function liveTenantById(projectId: string, tenantId: string) {
  return and(
    eq(embedTenants.id, tenantId),
    eq(embedTenants.projectId, projectId),
    isNull(embedTenants.removedAt),
  );
}
