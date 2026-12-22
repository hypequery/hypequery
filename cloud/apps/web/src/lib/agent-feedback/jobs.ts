import { and, asc, gte, inArray, isNull, sql } from "drizzle-orm";

import {
  assignClusters,
  feedbackGroupKey,
  type ClusterableReport,
  type KnownCluster,
  type NewCluster,
} from "./cluster";

/**
 * The daily clustering job (decision 0019 §9): deletes reports past
 * retention, then files every report not yet in a cluster. Each write is one statement (Neon's HTTP driver has no
 * interactive transactions), and a report is only ever assigned while it has
 * no cluster, so a run that stops halfway is finished by the next one. A new
 * cluster's id comes from its first report, so two runs at once create the
 * same clusters, not two sets.
 */

/** Reports clustered per run; the rest wait for the next run. */
export const CLUSTER_BATCH = 2000;
/** How long a cluster stays open to new reports. */
export const CLUSTER_WINDOW_DAYS = 90;
/**
 * How long a report is kept. Clusters older than this go too once no
 * report is left in them; a cluster with a newer report stays for it.
 */
export const FEEDBACK_RETENTION_DAYS = 180;
/** Reports deleted per run; a backlog is finished by the following runs. */
export const RETENTION_BATCH = 10_000;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface ClusterJobStore {
  unclustered(limit: number): Promise<ClusterableReport[]>;
  clusters(groupKeys: readonly string[], since: Date): Promise<KnownCluster[]>;
  createClusters(clusters: readonly NewCluster[]): Promise<void>;
  assign(assignments: ReadonlyMap<string, string>): Promise<number>;
  /** Deletes up to `limit` reports created before `before`, then the empty clusters as old. */
  expire(
    before: Date,
    limit: number,
  ): Promise<{ readonly reports: number; readonly clusters: number }>;
}

export async function postgresClusterJobStore(): Promise<ClusterJobStore> {
  const [{ db }, { agentFeedback, agentFeedbackCluster }] = await Promise.all([
    import("@/db"),
    import("@/db/schema"),
  ]);
  return {
    async unclustered(limit) {
      return db
        .select({
          id: agentFeedback.id,
          surface: agentFeedback.surface,
          tool: agentFeedback.tool,
          errorCode: agentFeedback.errorCode,
          summary: agentFeedback.summary,
          createdAt: agentFeedback.createdAt,
        })
        .from(agentFeedback)
        .where(isNull(agentFeedback.clusterId))
        .orderBy(asc(agentFeedback.createdAt), asc(agentFeedback.id))
        .limit(limit);
    },
    async clusters(groupKeys, since) {
      if (groupKeys.length === 0) return [];
      return db
        .select({
          id: agentFeedbackCluster.id,
          groupKey: agentFeedbackCluster.groupKey,
          signature: agentFeedbackCluster.signature,
          createdAt: agentFeedbackCluster.createdAt,
        })
        .from(agentFeedbackCluster)
        .where(
          and(
            inArray(agentFeedbackCluster.groupKey, [...groupKeys]),
            gte(agentFeedbackCluster.createdAt, since),
          ),
        );
    },
    async createClusters(clusters) {
      if (clusters.length === 0) return;
      await db
        .insert(agentFeedbackCluster)
        .values(
          clusters.map((cluster) => ({
            id: cluster.id,
            groupKey: cluster.groupKey,
            surface: cluster.surface,
            tool: cluster.tool,
            errorCode: cluster.errorCode,
            title: cluster.title,
            signature: [...cluster.signature],
            createdAt: cluster.createdAt,
          })),
        )
        .onConflictDoNothing({ target: agentFeedbackCluster.id });
    },
    async assign(assignments) {
      if (assignments.size === 0) return 0;
      const pairs = sql.join(
        [...assignments].map(([report, cluster]) => sql`(${report}, ${cluster})`),
        sql`, `,
      );
      const result = await db.execute(sql`
        UPDATE agent_feedback AS f SET cluster_id = v.cluster_id
        FROM (VALUES ${pairs}) AS v(id, cluster_id)
        WHERE f.id = v.id AND f.cluster_id IS NULL
        RETURNING f.id
      `);
      return result.rows.length;
    },
    async expire(before, limit) {
      const reports = await db.execute(sql`
        DELETE FROM agent_feedback
        WHERE id IN (
          SELECT id FROM agent_feedback
          WHERE created_at < ${before.toISOString()}::timestamptz
          ORDER BY created_at
          LIMIT ${limit}
        )
        RETURNING id
      `);
      // Only clusters past retention themselves, and only once nothing points at them.
      const clusters = await db.execute(sql`
        DELETE FROM agent_feedback_cluster AS c
        WHERE c.created_at < ${before.toISOString()}::timestamptz
          AND NOT EXISTS (SELECT 1 FROM agent_feedback AS f WHERE f.cluster_id = c.id)
        RETURNING c.id
      `);
      return { reports: reports.rows.length, clusters: clusters.rows.length };
    },
  };
}

export type ClusterJobResult = {
  readonly clustered: number;
  readonly created: number;
  /** Reports and empty clusters deleted for retention this run. */
  readonly expired: { readonly reports: number; readonly clusters: number };
};

export async function clusterAgentFeedback(
  options: {
    readonly now?: Date;
    readonly store?: ClusterJobStore;
    readonly newId?: (groupKey: string, exemplarReportId: string) => string;
  } = {},
): Promise<ClusterJobResult> {
  const now = options.now ?? new Date();
  const store = options.store ?? (await postgresClusterJobStore());
  // Retention first, so a report past it is never clustered on its way out.
  const expired = await store.expire(
    new Date(now.getTime() - FEEDBACK_RETENTION_DAYS * DAY_MS),
    RETENTION_BATCH,
  );
  const reports = await store.unclustered(CLUSTER_BATCH);
  if (reports.length === 0) return { clustered: 0, created: 0, expired };
  const groupKeys = [...new Set(reports.map(feedbackGroupKey))];
  const since = new Date(now.getTime() - CLUSTER_WINDOW_DAYS * DAY_MS);
  const known = await store.clusters(groupKeys, since);
  const { assignments, created } = assignClusters(reports, known, options.newId);
  // Clusters first: an assignment never points at a cluster that isn't there.
  await store.createClusters(created);
  const clustered = await store.assign(assignments);
  return { clustered, created: created.length, expired };
}
