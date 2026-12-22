import { and, desc, eq, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  deploymentVersions,
  deploymentActivations,
  deploymentReleases,
  projects,
} from "@/db/schema";

export function parseVersionLabel(value: string): number | null {
  if (!/^v[1-9][0-9]*$/.test(value)) return null;
  const number = Number(value.slice(1));
  return Number.isSafeInteger(number) && number <= 2147483647 ? number : null;
}
const projection = {
  version: deploymentVersions,
  createdByUserId: deploymentReleases.createdByUserId,
  createdByCredentialId: deploymentReleases.createdByCredentialId,
};
function view(row: {
  version: typeof deploymentVersions.$inferSelect;
  createdByUserId: string;
  createdByCredentialId: string | null;
}) {
  return {
    ...row.version,
    label: `v${row.version.number}`,
    publishedAt: row.version.publishedAt.toISOString(),
    createdByUserId: row.createdByUserId,
    createdByCredentialId: row.createdByCredentialId,
  };
}
export async function getPublishedVersion(projectId: string, number: number) {
  const row = (
    await db
      .select(projection)
      .from(deploymentVersions)
      .innerJoin(
        deploymentReleases,
        eq(deploymentReleases.identity, deploymentVersions.releaseIdentity),
      )
      .where(
        and(eq(deploymentVersions.projectId, projectId), eq(deploymentVersions.number, number)),
      )
      .limit(1)
  )[0];
  return row ? view(row) : undefined;
}
export async function versionForActivation(revision: string) {
  const row = (
    await db
      .select(projection)
      .from(deploymentActivations)
      .innerJoin(
        deploymentVersions,
        and(
          eq(deploymentVersions.projectId, deploymentActivations.projectId),
          eq(deploymentVersions.number, deploymentActivations.publishedVersion),
        ),
      )
      .innerJoin(
        deploymentReleases,
        eq(deploymentReleases.identity, deploymentVersions.releaseIdentity),
      )
      .where(eq(deploymentActivations.revision, revision))
      .limit(1)
  )[0];
  return row ? view(row) : undefined;
}
export async function listPublishedVersions(projectId: string, limit = 50, before?: number) {
  const rowsQuery = db
    .select(projection)
    .from(deploymentVersions)
    .innerJoin(
      deploymentReleases,
      eq(deploymentReleases.identity, deploymentVersions.releaseIdentity),
    )
    .where(
      and(
        eq(deploymentVersions.projectId, projectId),
        before === undefined ? undefined : lt(deploymentVersions.number, before),
      ),
    )
    .orderBy(desc(deploymentVersions.number))
    .limit(limit + 1);
  const [rows, current] = await Promise.all([rowsQuery, getCurrentPublishedVersion(projectId)]);
  return {
    versions: rows.slice(0, limit).map(view),
    nextBefore: rows.length > limit ? rows[limit - 1]!.version.number : null,
    currentRevision: current.currentRevision,
    currentVersion: current.currentVersion,
  };
}

/** The shell only needs the active label, not a paginated version list. */
export async function getCurrentPublishedVersion(projectId: string) {
  const current = (
    await db
      .select({
        revision: projects.currentRevision,
        number: deploymentActivations.publishedVersion,
      })
      .from(projects)
      .leftJoin(deploymentActivations, eq(deploymentActivations.revision, projects.currentRevision))
      .where(eq(projects.id, projectId))
      .limit(1)
  )[0];
  return {
    currentRevision: current?.revision ?? null,
    currentVersion: current?.number == null ? null : `v${current.number}`,
  };
}

/** The version that was live before the current activation, when it differs from the live one. */
export async function getPreviousLiveVersion(projectId: string) {
  const current = (
    await db
      .select({
        revision: projects.currentRevision,
        previousRevision: deploymentActivations.previousRevision,
        number: deploymentActivations.publishedVersion,
      })
      .from(projects)
      .innerJoin(
        deploymentActivations,
        eq(deploymentActivations.revision, projects.currentRevision),
      )
      .where(eq(projects.id, projectId))
      .limit(1)
  )[0];
  if (!current?.revision || !current.previousRevision) return null;
  const previous = await versionForActivation(current.previousRevision);
  if (!previous || previous.number === current.number) return null;
  return { version: previous, expectedRevision: current.revision };
}

/** A currently active version uses its latest activation epoch as the draft base. */
export async function publishedRevisionForVersion(projectId: string, number: number) {
  const row = (
    await db
      .select({
        revision: sql<string>`CASE WHEN ${deploymentActivations.publishedVersion} = ${deploymentVersions.number}
    THEN ${projects.currentRevision} ELSE ${deploymentVersions.firstActivationRevision} END`,
      })
      .from(deploymentVersions)
      .innerJoin(projects, eq(projects.id, deploymentVersions.projectId))
      .leftJoin(deploymentActivations, eq(deploymentActivations.revision, projects.currentRevision))
      .where(
        and(eq(deploymentVersions.projectId, projectId), eq(deploymentVersions.number, number)),
      )
      .limit(1)
  )[0];
  return row?.revision;
}
