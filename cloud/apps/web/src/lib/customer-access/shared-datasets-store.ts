import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { projects } from "@/db/schema";
import { userActor } from "@/lib/audit/events";
import { atomically, auditEventForProject } from "@/lib/audit/store";
import type { SharedDatasetChoices } from "./contract-customer-scope";

export async function readSharedDatasets(projectId: string): Promise<SharedDatasetChoices | null> {
  const [row] = await db
    .select({ shared: projects.sharedDatasets })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  return row?.shared ?? null;
}

/**
 * Records one dataset as shared on purpose, with its audit event in the same
 * transaction: every customer can read it, so an Admin can see who said so.
 * Concurrent confirmations merge.
 */
export async function confirmSharedDataset(input: {
  projectId: string;
  dataset: string;
  column: string;
  userId: string;
}) {
  const now = new Date();
  const choice = { column: input.column, by: input.userId, at: now.toISOString() };
  await atomically((executor) => [
    executor
      .update(projects)
      .set({
        sharedDatasets: sql`coalesce(${projects.sharedDatasets}, '{}'::jsonb) || ${JSON.stringify({ [input.dataset]: choice })}::jsonb`,
      })
      .where(eq(projects.id, input.projectId)),
    executor.execute(
      auditEventForProject({
        projectId: input.projectId,
        actor: userActor(input.userId),
        action: "dataset.shared_confirmed",
        targetType: "dataset",
        targetId: input.dataset,
        metadata: { column: input.column },
        createdAt: now,
      }),
    ),
  ]);
}
