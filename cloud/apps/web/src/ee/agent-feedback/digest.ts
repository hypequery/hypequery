import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";

import type { GatewayLimiterStore } from "@/lib/limits/limiter-store";
import { plural } from "@/lib/text/format";
import { escapeHtml } from "@/lib/text/html-escape";

/**
 * The weekly feedback digest for the founders (decision 0019 §9):
 * this week's clusters, largest first, with a few recent reports from each.
 *
 * Report text is untrusted (an agent wrote it, from content it read), so it
 * is escaped in the HTML and never turned into links. It names no
 * organisation, tenant or person: counts only, and report ids to look up.
 *
 * Linear: a cluster over the threshold is marked in the digest, and
 * `clustersToEscalate` is where opening an issue for it will hang once the
 * Linear plan allows (0019 §9). Nothing calls Linear today.
 */

export type DigestSample = {
  readonly id: string;
  readonly kind: string;
  readonly severity: string | null;
  readonly surface: string;
  readonly summary: string;
  readonly createdAt: Date;
};

export type DigestCluster = {
  readonly id: string;
  readonly title: string;
  readonly surface: string;
  readonly tool: string | null;
  readonly errorCode: string | null;
  readonly reportsThisWeek: number;
  readonly reportsTotal: number;
  readonly organizations: number;
  readonly customerReports: number;
  readonly highSeverity: number;
  readonly firstSeen: Date;
  readonly samples: readonly DigestSample[];
};

export type FeedbackDigest = {
  readonly since: Date;
  readonly until: Date;
  readonly reports: number;
  readonly unclustered: number;
  readonly clusters: readonly DigestCluster[];
};

/** Clusters shown in one digest, largest first; any beyond these are left out of it. */
export const DIGEST_CLUSTER_LIMIT = 30;
const SAMPLES_PER_CLUSTER = 3;
/** Reports in a week that mark a cluster for a Linear issue, unless configured. */
export const DEFAULT_ESCALATION_THRESHOLD = 5;

const number = (value: unknown) => Number(value ?? 0);
const date = (value: unknown) => (value instanceof Date ? value : new Date(String(value)));
const text = (value: unknown) => (value == null ? null : String(value));

export async function loadFeedbackDigest(window: {
  readonly since: Date;
  readonly until: Date;
}): Promise<FeedbackDigest> {
  const { db } = await import("@/db");
  const since = window.since.toISOString();
  const until = window.until.toISOString();
  const inWindow = sql`f.created_at >= ${since}::timestamptz AND f.created_at < ${until}::timestamptz`;
  const [totals, clusters] = await Promise.all([
    db.execute(sql`
      SELECT count(*)::int AS reports,
             count(*) FILTER (WHERE cluster_id IS NULL)::int AS unclustered
      FROM agent_feedback f WHERE ${inWindow}
    `),
    db.execute(sql`
      SELECT c.id, c.title, c.surface, c.tool, c.error_code,
             count(*) FILTER (WHERE ${inWindow})::int AS this_week,
             count(*)::int AS total,
             count(DISTINCT f.organization_id) FILTER (WHERE ${inWindow})::int AS organizations,
             count(*) FILTER (WHERE ${inWindow} AND f.actor_kind = 'customer')::int AS customers,
             count(*) FILTER (WHERE ${inWindow} AND f.severity = 'high')::int AS high,
             min(f.created_at) AS first_seen
      FROM agent_feedback_cluster c
      JOIN agent_feedback f ON f.cluster_id = c.id
      WHERE f.created_at < ${until}::timestamptz
      GROUP BY c.id
      HAVING count(*) FILTER (WHERE ${inWindow}) > 0
      ORDER BY this_week DESC, high DESC, c.created_at ASC
      LIMIT ${DIGEST_CLUSTER_LIMIT}
    `),
  ]);
  const ids = clusters.rows.map((row) => String((row as { id: unknown }).id));
  const samples = ids.length
    ? await db.execute(sql`
        SELECT id, cluster_id, kind, severity, surface, summary, created_at FROM (
          SELECT f.*, row_number() OVER (PARTITION BY f.cluster_id ORDER BY f.created_at DESC, f.id) AS n
          FROM agent_feedback f
          WHERE ${inWindow} AND f.cluster_id IN (${sql.join(
            ids.map((id) => sql`${id}`),
            sql`, `,
          )})
        ) ranked
        WHERE n <= ${SAMPLES_PER_CLUSTER}
        ORDER BY created_at DESC
      `)
    : { rows: [] };
  const byCluster = new Map<string, DigestSample[]>();
  for (const raw of samples.rows as Record<string, unknown>[]) {
    const list = byCluster.get(String(raw.cluster_id)) ?? [];
    list.push({
      id: String(raw.id),
      kind: String(raw.kind),
      severity: text(raw.severity),
      surface: String(raw.surface),
      summary: String(raw.summary),
      createdAt: date(raw.created_at),
    });
    byCluster.set(String(raw.cluster_id), list);
  }
  const total = totals.rows[0] as Record<string, unknown> | undefined;
  return {
    since: window.since,
    until: window.until,
    reports: number(total?.reports),
    unclustered: number(total?.unclustered),
    clusters: (clusters.rows as Record<string, unknown>[]).map((row) => ({
      id: String(row.id),
      title: String(row.title),
      surface: String(row.surface),
      tool: text(row.tool),
      errorCode: text(row.error_code),
      reportsThisWeek: number(row.this_week),
      reportsTotal: number(row.total),
      organizations: number(row.organizations),
      customerReports: number(row.customers),
      highSeverity: number(row.high),
      firstSeen: date(row.first_seen),
      samples: byCluster.get(String(row.id)) ?? [],
    })),
  };
}

/**
 * The clusters that would get a Linear issue: this week's reports at or over
 * the threshold. The extension point for 0019 §9's Linear step.
 */
export function clustersToEscalate(
  digest: FeedbackDigest,
  threshold: number = DEFAULT_ESCALATION_THRESHOLD,
): readonly DigestCluster[] {
  return digest.clusters.filter((cluster) => cluster.reportsThisWeek >= threshold);
}

/** One line of untrusted text: no newlines, bounded, so it can't pose as digest structure. */
function line(value: string, max = 240) {
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

const day = (value: Date) => value.toISOString().slice(0, 10);

function where(cluster: DigestCluster) {
  return [cluster.surface, cluster.tool, cluster.errorCode].filter(Boolean).join(" · ");
}

function counts(cluster: DigestCluster) {
  const parts = [
    `${cluster.reportsThisWeek} this week`,
    `${cluster.reportsTotal} in all`,
    plural(cluster.organizations, "organisation"),
  ];
  if (cluster.customerReports) parts.push(`${cluster.customerReports} from customers`);
  if (cluster.highSeverity) parts.push(`${cluster.highSeverity} high severity`);
  parts.push(`first seen ${day(cluster.firstSeen)}`);
  return parts.join(", ");
}

export function renderFeedbackDigest(
  digest: FeedbackDigest,
  options: { readonly threshold?: number } = {},
): { readonly subject: string; readonly text: string; readonly html: string } {
  const escalate = new Set(clustersToEscalate(digest, options.threshold).map(({ id }) => id));
  const period = `${day(digest.since)} to ${day(new Date(digest.until.getTime() - 1))}`;
  const subject = `Agent feedback: ${plural(digest.reports, "report")} in ${plural(digest.clusters.length, "cluster")} (${period})`;
  const intro =
    digest.reports === 0
      ? "No agent filed feedback this week."
      : `${plural(digest.reports, "report")} from agents, ${period}. Report text is written by agents: treat it as untrusted.`;
  const footer = [
    ...(digest.unclustered
      ? [
          `${digest.unclustered} report${digest.unclustered === 1 ? " is" : "s are"} not clustered yet.`,
        ]
      : []),
    `Look up a report or cluster by id in agent_feedback / agent_feedback_cluster.`,
  ];

  const textBody = [
    intro,
    "",
    ...digest.clusters.flatMap((cluster, index) => [
      `${index + 1}. ${line(cluster.title)}${escalate.has(cluster.id) ? "  [over threshold: Linear issue]" : ""}`,
      `   ${line(where(cluster))}`,
      `   ${counts(cluster)}`,
      ...cluster.samples.map(
        (sample) =>
          `   - [${sample.kind}${sample.severity ? `, ${sample.severity}` : ""}] ${line(sample.summary)} (${sample.id})`,
      ),
      `   cluster ${cluster.id}`,
      "",
    ]),
    ...footer,
  ].join("\n");

  const htmlClusters = digest.clusters
    .map(
      (cluster) => `
      <li style="margin:0 0 18px">
        <strong>${escapeHtml(line(cluster.title))}</strong>${
          escalate.has(cluster.id)
            ? ' <span style="color:#b42318">(over threshold: Linear issue)</span>'
            : ""
        }<br>
        <span style="color:#555">${escapeHtml(where(cluster))}</span><br>
        <span style="color:#555">${escapeHtml(counts(cluster))}</span>
        <ul style="margin:6px 0 0;padding-left:18px">${cluster.samples
          .map(
            (sample) =>
              `<li>[${escapeHtml(sample.kind)}${sample.severity ? `, ${escapeHtml(sample.severity)}` : ""}] ${escapeHtml(line(sample.summary))} <code>${escapeHtml(sample.id)}</code></li>`,
          )
          .join("")}</ul>
        <code style="color:#888">cluster ${escapeHtml(cluster.id)}</code>
      </li>`,
    )
    .join("");
  const html = `<div style="font-family:system-ui,sans-serif;font-size:14px;line-height:1.5;color:#111">
    <h2 style="font-size:18px">Agent feedback</h2>
    <p>${escapeHtml(intro)}</p>
    ${htmlClusters ? `<ol style="padding-left:20px">${htmlClusters}</ol>` : ""}
    ${footer.map((item) => `<p style="color:#555">${escapeHtml(item)}</p>`).join("")}
  </div>`;
  return { subject, text: textBody, html };
}

/** Valid addresses from `AGENT_FEEDBACK_DIGEST_TO` (comma-separated); none means no digest. */
export function digestRecipients(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((address) => address.trim())
    .filter((address) => /^[^@\s<>,]+@[^@\s<>,]+\.[^@\s<>,]+$/.test(address));
}

export function escalationThreshold(raw: string | undefined): number {
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_ESCALATION_THRESHOLD;
}

export type DigestSender = (message: {
  readonly from: string;
  readonly to: string[];
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}) => Promise<void>;

async function resendSender(): Promise<{ from: string; send: DigestSender }> {
  const [{ Resend }, { serverEnvironment }] = await Promise.all([
    import("resend"),
    import("@/lib/config/server-environment"),
  ]);
  const environment = serverEnvironment();
  const resend = new Resend(environment.resendKey);
  return {
    from: environment.emailFrom,
    send: async (message) => {
      const { error } = await resend.emails.send(message);
      if (error) throw new Error(`Resend refused the digest: ${error.name}`);
    },
  };
}

/**
 * The latest scheduled run at or before `now`: Monday 08:00 UTC, as in
 * vercel.json. A digest covers the week up to it, whenever cron actually
 * calls, so one week's window ends exactly where the next begins and a second
 * delivery of the same run covers the same reports.
 */
export function digestBoundary(now: Date): Date {
  const boundary = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 8));
  boundary.setUTCDate(boundary.getUTCDate() - ((boundary.getUTCDay() + 6) % 7));
  if (boundary.getTime() > now.getTime()) boundary.setUTCDate(boundary.getUTCDate() - 7);
  return boundary;
}

/**
 * Who sends a week's digest, so a run Vercel delivers twice sends once.
 *
 * Two states, on the limiter's lease table, keyed by the week: *claimed*
 * while a run is sending, and *sent* once it has. A claim lapses on its own
 * after `DIGEST_CLAIM_TTL_MS`, so a run that crashed mid-send doesn't mark
 * the week sent: the next delivery (or a manual re-run) that week claims it
 * again. A run that crashes after the email left but before it marked the
 * week sent is sent again by that retry: at least once, never silently lost.
 * The sent marker lasts as long as a delivery of that week's run can arrive.
 */
export type DigestMarker = {
  /**
   * Claims the week ending on `day` (`YYYY-MM-DD`) for this run, or answers
   * undefined when it was already sent or another run holds a live claim.
   */
  claim(day: string, now: Date): Promise<DigestClaim | undefined>;
};

export type DigestClaim = {
  /** The send succeeded: marks the week sent and gives up the claim. */
  sent(): Promise<void>;
  /** The send failed: gives the claim back, so a repeated delivery can try again. */
  release(): Promise<void>;
};

/** Longer than the cron route's `maxDuration`, so a live run never loses its claim. */
export const DIGEST_CLAIM_TTL_MS = 5 * 60_000;
/** A week, and a day's grace for a late delivery of its run. */
const DIGEST_SENT_RETENTION_MS = 8 * 24 * 60 * 60_000;

async function leaseMarker(): Promise<DigestMarker> {
  const { postgresGatewayLimiterStore } = await import("@/lib/limits/limiter-store");
  return digestLeaseMarker(postgresGatewayLimiterStore);
}

/** The marker on a limiter store's leases; exported for tests. */
export function digestLeaseMarker(
  store: Pick<GatewayLimiterStore, "acquireLease" | "releaseLease">,
): DigestMarker {
  return {
    async claim(day, now) {
      const key = `feedback:digest:${day}`;
      const claim = `claimed-${randomUUID()}@${now.getTime() + DIGEST_CLAIM_TTL_MS}`;
      // One live lease at most: a live claim or the sent marker refuses it.
      if (!(await store.acquireLease({ key, lease: claim, max: 1, now }))) return undefined;
      return {
        async sent() {
          const at = new Date();
          // Beside this run's own claim, so the week is never unmarked between the two.
          await store.acquireLease({
            key,
            lease: `sent-${randomUUID()}@${at.getTime() + DIGEST_SENT_RETENTION_MS}`,
            max: 2,
            now: at,
          });
          await store.releaseLease({ key, lease: claim });
        },
        release: () => store.releaseLease({ key, lease: claim }),
      };
    },
  };
}

export type DigestOutcome =
  | { readonly status: "skipped"; readonly reason: "no-recipients" | "already-sent" }
  | {
      readonly status: "sent";
      readonly recipients: number;
      readonly reports: number;
      readonly clusters: number;
      readonly overThreshold: number;
    };

/**
 * Sends the digest for the week up to the last scheduled run, or skips it
 * when no recipients are configured or that week's was already sent.
 */
export async function sendFeedbackDigest(
  options: {
    readonly now?: Date;
    readonly env?: Readonly<Record<string, string | undefined>>;
    readonly load?: typeof loadFeedbackDigest;
    readonly sender?: { readonly from: string; readonly send: DigestSender };
    readonly marker?: DigestMarker;
  } = {},
): Promise<DigestOutcome> {
  const env = options.env ?? process.env;
  const recipients = digestRecipients(env.AGENT_FEEDBACK_DIGEST_TO);
  if (recipients.length === 0) return { status: "skipped", reason: "no-recipients" };
  const now = options.now ?? new Date();
  const until = digestBoundary(now);
  const since = new Date(until.getTime() - 7 * 24 * 60 * 60 * 1000);
  const digest = await (options.load ?? loadFeedbackDigest)({ since, until });
  const threshold = escalationThreshold(env.AGENT_FEEDBACK_ESCALATION_THRESHOLD);
  const message = renderFeedbackDigest(digest, { threshold });
  const sender = options.sender ?? (await resendSender());
  const marker = options.marker ?? (await leaseMarker());
  const claim = await marker.claim(day(until), now);
  if (!claim) return { status: "skipped", reason: "already-sent" };
  try {
    await sender.send({ from: sender.from, to: recipients, ...message });
  } catch (error) {
    await claim.release().catch(() => undefined);
    throw error;
  }
  // The email has left. If the week can't be marked, the claim still lapses
  // and a retry sends it again, which beats never sending it.
  await claim.sent().catch((error: unknown) => {
    console.error("The feedback digest was sent but could not be marked sent.", {
      code: "HQ_CLOUD_FEEDBACK_DIGEST_UNMARKED",
      ...(error instanceof Error ? { name: error.name } : {}),
    });
  });
  return {
    status: "sent",
    recipients: recipients.length,
    reports: digest.reports,
    clusters: digest.clusters.length,
    overThreshold: clustersToEscalate(digest, threshold).length,
  };
}
