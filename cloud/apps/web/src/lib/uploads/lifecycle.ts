import { and, eq, inArray, ne } from "drizzle-orm";

import { db } from "@/db";
import { csvUploads } from "@/db/schema";

import { enqueueProjectDrop } from "./store";

/**
 * Decision 0023 §6: deleting an organisation drops every uploading
 * project's database and reader on the upload store.
 *
 * Called *before* the organisation row is deleted, and allowed to throw: if
 * the drop jobs can't be queued the deletion fails and can be retried, rather
 * than leaving uploaded customer data behind with nothing pointing at it.
 * `csv_upload` has no foreign key to project or organisation, so the queued
 * `drop_project` rows survive the cascade and the ingest worker runs them
 * afterwards. If the deletion itself then fails, the data is dropped from an
 * organisation the user had already asked to delete: the safer direction.
 *
 * No `upload.project_dropped` audit event is written here: `audit_event`
 * cascades with the organisation, so the row would vanish with it. One
 * operational log line per organisation records the drop instead.
 */
export interface OrganizationUploadDropDeps {
  readonly listUploadingProjects: (organizationId: string) => Promise<readonly string[]>;
  readonly enqueueProjectDrop: (organizationId: string, projectId: string) => Promise<number>;
  readonly log: (line: string) => void;
}

async function listUploadingProjects(organizationId: string): Promise<readonly string[]> {
  const rows = await db
    .selectDistinct({ projectId: csvUploads.projectId })
    .from(csvUploads)
    .where(
      and(
        eq(csvUploads.organizationId, organizationId),
        inArray(csvUploads.kind, ["load", "load_into"]),
        ne(csvUploads.status, "dropped"),
      ),
    );
  return rows.map((row) => row.projectId);
}

const defaultDeps: OrganizationUploadDropDeps = {
  listUploadingProjects,
  enqueueProjectDrop,
  log: (line) => console.info(line),
};

/** Queues a drop for every project in the organisation that holds uploads. Returns jobs queued. */
export async function dropOrganizationUploads(
  organizationId: string,
  deps: OrganizationUploadDropDeps = defaultDeps,
): Promise<number> {
  const projectIds = await deps.listUploadingProjects(organizationId);
  let jobs = 0;
  for (const projectId of projectIds) {
    jobs += await deps.enqueueProjectDrop(organizationId, projectId);
  }
  if (projectIds.length) {
    deps.log(
      JSON.stringify({
        level: "info",
        message: "Queued upload drops for a deleted organisation.",
        event: "upload.organization_dropped",
        organizationId,
        projects: projectIds.length,
        jobs,
      }),
    );
  }
  return jobs;
}
