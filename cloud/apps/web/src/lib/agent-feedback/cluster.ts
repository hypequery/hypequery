import { createHash } from "node:crypto";

/**
 * Groups agent feedback reports that describe the same problem
 * (decision 0019 §9). Deterministic and local: reports are grouped by where
 * they came from (surface, tool, error code), then by how many normalised
 * words their summaries share. No model is called, so the same reports
 * always land in the same clusters and nothing leaves the app.
 */

export type ClusterableReport = {
  readonly id: string;
  readonly surface: string;
  readonly tool: string | null;
  readonly errorCode: string | null;
  readonly summary: string;
  readonly createdAt: Date;
};

export type KnownCluster = {
  readonly id: string;
  readonly groupKey: string;
  readonly signature: readonly string[];
  readonly createdAt: Date;
};

export type NewCluster = KnownCluster & {
  readonly surface: string;
  readonly tool: string | null;
  readonly errorCode: string | null;
  readonly title: string;
};

/** Two summaries in one group are the same problem when they share this much (Jaccard). */
export const SIMILARITY_THRESHOLD = 0.5;

const STOPWORDS = new Set(
  `a about after again all also am an and any are as at be because been before but by can
   could did do does doesn doesnt don dont for from get got had has have how i if in into
   id is isn isnt it its just me my no not of on once only or our out so some than that the
   their them then there these they this those to too tried try trying up use used using
   very was wasn wasnt we were what when where which while who why will with would you your`
    .split(/\s+/)
    .filter(Boolean),
);

function stem(word: string): string {
  if (word.length > 4 && word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  return word;
}

/**
 * A summary as the sorted, distinct words that identify the problem: lower
 * case, without redaction markers, ids, numbers or common words.
 */
export function normaliseFeedbackText(text: string): string[] {
  const words = text
    .toLowerCase()
    .replace(/\[redacted:[a-z-]+\]/g, " ")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, " ")
    .replace(/\breq_[0-9a-f]+\b/g, " ")
    .split(/[^a-z0-9_]+/)
    .filter((word) => word.length > 1 && !/^[0-9_]+$/.test(word) && !/^[0-9a-f]{8,}$/.test(word))
    .filter((word) => !STOPWORDS.has(word))
    .map(stem);
  return [...new Set(words)].sort();
}

/** The part of a report that must match exactly for two reports to share a cluster. */
export function feedbackGroupKey(report: {
  readonly surface: string;
  readonly tool: string | null;
  readonly errorCode: string | null;
}): string {
  const part = (value: string | null) => value?.trim().toLowerCase() || "-";
  return `${report.surface}|${part(report.tool)}|${part(report.errorCode)}`;
}

/** Jaccard similarity of two word sets; two empty summaries are alike. */
export function similarity(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 && b.length === 0) return 1;
  const left = new Set(a);
  let shared = 0;
  for (const word of new Set(b)) if (left.has(word)) shared += 1;
  const union = left.size + new Set(b).size - shared;
  return union === 0 ? 0 : shared / union;
}

function byAge(a: { createdAt: Date; id: string }, b: { createdAt: Date; id: string }) {
  return a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * A new cluster's id, from its group and the report that starts it. Two runs
 * over the same reports name the same clusters, so the second one's insert
 * finds them there instead of leaving empty twins behind.
 */
export function clusterId(groupKey: string, exemplarReportId: string): string {
  return createHash("sha256")
    .update(`hypequery:feedback-cluster:v1\0${groupKey}\0${exemplarReportId}`)
    .digest("hex")
    .slice(0, 32);
}

/**
 * Assigns each report to the most similar cluster in its group, or starts a
 * new one with the report as its exemplar. Reports are taken oldest first and
 * ties go to the oldest cluster, so the outcome doesn't depend on row order.
 */
export function assignClusters(
  reports: readonly ClusterableReport[],
  clusters: readonly KnownCluster[],
  newId: (groupKey: string, exemplarReportId: string) => string = clusterId,
): { readonly assignments: ReadonlyMap<string, string>; readonly created: readonly NewCluster[] } {
  const byGroup = new Map<string, KnownCluster[]>();
  for (const cluster of [...clusters].sort(byAge)) {
    const group = byGroup.get(cluster.groupKey) ?? [];
    group.push(cluster);
    byGroup.set(cluster.groupKey, group);
  }
  const assignments = new Map<string, string>();
  const created: NewCluster[] = [];
  for (const report of [...reports].sort(byAge)) {
    const groupKey = feedbackGroupKey(report);
    const signature = normaliseFeedbackText(report.summary);
    const group = byGroup.get(groupKey) ?? [];
    let best: { cluster: KnownCluster; score: number } | null = null;
    for (const cluster of group) {
      const score = similarity(signature, cluster.signature);
      if (score >= SIMILARITY_THRESHOLD && (!best || score > best.score)) best = { cluster, score };
    }
    if (best) {
      assignments.set(report.id, best.cluster.id);
      continue;
    }
    const cluster: NewCluster = {
      id: newId(groupKey, report.id),
      groupKey,
      signature,
      createdAt: report.createdAt,
      surface: report.surface,
      tool: report.tool,
      errorCode: report.errorCode,
      title: report.summary,
    };
    created.push(cluster);
    group.push(cluster);
    byGroup.set(groupKey, group);
    assignments.set(report.id, cluster.id);
  }
  return { assignments, created };
}
