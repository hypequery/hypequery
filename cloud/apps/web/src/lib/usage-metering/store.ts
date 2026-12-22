import { and, eq, sql } from "drizzle-orm";

import { db } from "@/db";
import { organizationExecutionMonths, usageMeterEvents } from "@/db/schema";
import type { BillablePlan, MonthlyExecutionCount } from "./plan-usage";
import {
  summarizeEmbedChatUsage,
  summarizeOrganizationUsage,
  summarizeTenantUsage,
  usageQueryStart,
  type TenantLabels,
} from "./overview";

/** The deliberately small, redacted billing event. */
export interface BillableUsageInput {
  readonly requestId: string;
  readonly traceId: string;
  readonly projectId: string;
  readonly transport: "rest" | "mcp";
  readonly completedAt: Date;
  /** The tenant key the execution was scoped to; null for an unscoped call. */
  readonly tenantKey?: string | null;
  /** `usageSubjectHash` of the end user; null when no end user is behind the call. */
  readonly subjectHash?: string | null;
  /**
   * The organisation's plan and its included executions when the execution
   * was served, resolved in app code (`readOrganizationPlan`) and
   * cached by the gateway. Absent when the plan couldn't be read: the
   * execution is still counted, against the allowance the month last recorded.
   */
  readonly plan?: BillablePlan;
}

/**
 * One atomic statement resolves the organization from the authenticated
 * project, inserts the ledger row and, only if the row is new, counts it on
 * the organisation's month. The primary key makes a retry after an
 * uncertain commit safe, and a duplicate never counts twice. Overage is
 * counted against `input.plan`'s allowance, the one in effect when the
 * execution was served.
 * No FK points at mutable/deletable customer resources: historical usage must
 * survive their deletion.
 *
 * Returns the organisation's month after this execution, or nothing for a
 * duplicate delivery (the first delivery already reported it).
 */
export async function insertBillableUsage(
  input: BillableUsageInput,
): Promise<MonthlyExecutionCount | undefined> {
  const known = input.plan !== undefined;
  const included = input.plan?.includedExecutions ?? null;
  // The allowance this execution is counted against: the plan's, or, when the
  // plan couldn't be read, the one the month last recorded.
  const allowance = sql`(CASE WHEN ${known}::boolean THEN ${included}::bigint
    ELSE organization_execution_month.included_executions END)`;
  const inserted = await db.execute(sql`
    WITH inserted AS (
      INSERT INTO usage_meter_event
        (request_id, trace_id, organization_id, project_id, transport, completed_at,
          tenant_key, subject_hash)
      SELECT ${input.requestId}, ${input.traceId}, project.organization_id,
        project.id, ${input.transport}, ${input.completedAt.toISOString()}::timestamptz,
        ${input.tenantKey ?? null}::text, ${input.subjectHash ?? null}::text
      FROM project
      WHERE project.id = ${input.projectId}
      ON CONFLICT (request_id) DO NOTHING
      RETURNING organization_id, completed_at
    ), counted AS (
      INSERT INTO organization_execution_month
        (organization_id, month, executions, overage_executions, included_executions, updated_at)
      SELECT organization_id,
        date_trunc('month', completed_at AT TIME ZONE 'UTC')::date, 1,
        CASE WHEN ${included}::bigint < 1 THEN 1 ELSE 0 END, ${included}::bigint, now()
      FROM inserted
      ON CONFLICT (organization_id, month) DO UPDATE SET
        executions = organization_execution_month.executions + 1,
        overage_executions = organization_execution_month.overage_executions
          + CASE WHEN organization_execution_month.executions + 1 > ${allowance}
            THEN 1 ELSE 0 END,
        included_executions = ${allowance},
        updated_at = now()
      RETURNING organization_id, month, executions, overage_executions
    )
    SELECT organization_id, to_char(month, 'YYYY-MM-DD') AS month,
      executions::text AS executions, overage_executions::text AS overage_executions
    FROM counted
  `);
  const row = inserted.rows[0] as
    | { organization_id: string; month: string; executions: string; overage_executions: string }
    | undefined;
  if (row) {
    return {
      organizationId: row.organization_id,
      month: row.month,
      plan: input.plan?.plan ?? null,
      executions: Number(row.executions),
      overageExecutions: Number(row.overage_executions),
    };
  }
  // A duplicate delivery is a success, including after its source project
  // was deleted. A mismatched ID or unknown project is never accepted.
  const existing = await db
    .select({
      traceId: usageMeterEvents.traceId,
      projectId: usageMeterEvents.projectId,
      transport: usageMeterEvents.transport,
      tenantKey: usageMeterEvents.tenantKey,
      subjectHash: usageMeterEvents.subjectHash,
    })
    .from(usageMeterEvents)
    .where(eq(usageMeterEvents.requestId, input.requestId))
    .limit(1);
  if (
    existing[0]?.traceId !== input.traceId ||
    existing[0]?.projectId !== input.projectId ||
    existing[0]?.transport !== input.transport ||
    existing[0]?.tenantKey !== (input.tenantKey ?? null) ||
    existing[0]?.subjectHash !== (input.subjectHash ?? null)
  ) {
    throw new Error("Usage event could not be bound to its organization.");
  }
  return undefined;
}

/**
 * An organisation's billable executions so far in one UTC month (`month` is
 * its first day): one primary-key read, what a paid plan's soft allowance and
 * cap are checked against (`lib/limits/execution-allowance.ts`).
 */
export async function monthExecutions(organizationId: string, month: string): Promise<number> {
  const [row] = await db
    .select({ executions: organizationExecutionMonths.executions })
    .from(organizationExecutionMonths)
    .where(
      and(
        eq(organizationExecutionMonths.organizationId, organizationId),
        eq(organizationExecutionMonths.month, month),
      ),
    )
    .limit(1);
  return row?.executions ?? 0;
}

/**
 * An organisation's billable executions over all time, counted no further
 * than `atMost`: what a trial's total allowance is checked against.
 * The bound keeps the scan to the allowance's size, even for an organisation
 * that ran millions of executions on a paid plan before it lapsed.
 */
export async function ledgerExecutionsAtMost(
  organizationId: string,
  atMost: number,
): Promise<number> {
  const result = await db.execute(sql`
    SELECT count(*)::text AS total
    FROM (
      SELECT 1 FROM usage_meter_event
      WHERE organization_id = ${organizationId}
      LIMIT ${Math.max(0, Math.floor(atMost))}
    ) AS counted
  `);
  return Number((result.rows[0] as { total: string } | undefined)?.total ?? 0);
}

/**
 * An organisation's executions and overage for one UTC month (`month` is its
 * first day, `YYYY-MM-01`), for overage billing and Settings › Billing.
 *Zeroes for a month with no executions.
 */
export async function organizationExecutionMonth(organizationId: string, month: string) {
  const [row] = await db
    .select({
      executions: organizationExecutionMonths.executions,
      overageExecutions: organizationExecutionMonths.overageExecutions,
      includedExecutions: organizationExecutionMonths.includedExecutions,
    })
    .from(organizationExecutionMonths)
    .where(
      and(
        eq(organizationExecutionMonths.organizationId, organizationId),
        eq(organizationExecutionMonths.month, month),
      ),
    )
    .limit(1);
  return {
    executions: row?.executions ?? 0,
    overageExecutions: row?.overageExecutions ?? 0,
    includedExecutions: row?.includedExecutions ?? null,
  };
}

/**
 * Whether this request's unit is already in the ledger: the read-back after a
 * write whose commit is uncertain. Matched on the request ID the insert is
 * idempotent on, and on the trace and project it was written with.
 */
export async function billableUsageRecorded(
  input: Pick<BillableUsageInput, "requestId" | "traceId" | "projectId">,
): Promise<boolean> {
  const rows = await db
    .select({ traceId: usageMeterEvents.traceId, projectId: usageMeterEvents.projectId })
    .from(usageMeterEvents)
    .where(eq(usageMeterEvents.requestId, input.requestId))
    .limit(1);
  return rows[0]?.traceId === input.traceId && rows[0]?.projectId === input.projectId;
}

/** Billable executions in a half-open accounting period, sourced only from the ledger. */
export async function billableUsageTotal(
  organizationId: string,
  from: Date,
  until: Date,
): Promise<bigint> {
  if (until <= from) throw new Error("Usage period must have a positive duration.");
  const result = await db.execute(sql`
    SELECT count(*)::text AS total
    FROM usage_meter_event
    WHERE organization_id = ${organizationId}
      AND completed_at >= ${from.toISOString()}::timestamptz
      AND completed_at < ${until.toISOString()}::timestamptz
  `);
  return BigInt((result.rows[0] as { total: string } | undefined)?.total ?? "0");
}

/** Organization-scoped daily totals for the current and preceding UTC month. */
export async function getOrganizationUsageOverview(organizationId: string, now = new Date()) {
  const from = usageQueryStart(now);
  const result = await db.execute(sql`
    SELECT to_char(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
      transport, count(*)::text AS total
    FROM usage_meter_event
    WHERE organization_id = ${organizationId}
      AND completed_at >= ${from.toISOString()}::timestamptz
      AND completed_at < ${now.toISOString()}::timestamptz
    GROUP BY 1, 2
    ORDER BY 1, 2
  `);
  const rows = result.rows.map((value) => {
    const row = value as { day: string; transport: string; total: string };
    const transport = row.transport;
    if (transport !== "rest" && transport !== "mcp") {
      throw new Error("Usage event has an unknown transport.");
    }
    return {
      day: row.day,
      transport: transport as "rest" | "mcp",
      total: BigInt(row.total),
    };
  });
  return summarizeOrganizationUsage(rows, now);
}

type LabelColumns = {
  tenant_name: string | null;
  project_name: string | null;
};

const labelsOf = (row: LabelColumns): TenantLabels => ({
  tenantName: row.tenant_name,
  projectName: row.project_name,
});

/**
 * Embedded chat messages and model tokens by tenant for the current and
 * preceding UTC month. Usage comes only from this organization's
 * `embed_chat_usage` rows; labels are joined where the project and tenant
 * still exist.
 */
export async function getOrganizationEmbedChatUsage(organizationId: string, now = new Date()) {
  const from = usageQueryStart(now).toISOString().slice(0, 10);
  const today = now.toISOString().slice(0, 10);
  const result = await db.execute(sql`
    SELECT to_char(embed_chat_usage.day, 'YYYY-MM') AS month,
      embed_chat_usage.project_id, embed_chat_usage.tenant_key,
      sum(embed_chat_usage.messages)::text AS messages,
      sum(embed_chat_usage.input_tokens + embed_chat_usage.cache_creation_input_tokens
        + embed_chat_usage.cache_read_input_tokens)::text AS input_tokens,
      sum(embed_chat_usage.output_tokens)::text AS output_tokens,
      sum(embed_chat_usage.weighted_tokens)::text AS counted_tokens,
      embed_tenant.display_name AS tenant_name, project.name AS project_name
    FROM embed_chat_usage
    LEFT JOIN project ON project.id = embed_chat_usage.project_id
    LEFT JOIN embed_tenant
      ON embed_tenant.project_id = embed_chat_usage.project_id
      AND embed_tenant.tenant_key = embed_chat_usage.tenant_key
    WHERE embed_chat_usage.organization_id = ${organizationId}
      AND embed_chat_usage.day >= ${from}::date
      AND embed_chat_usage.day <= ${today}::date
    GROUP BY 1, 2, 3, 8, 9
  `);
  return summarizeEmbedChatUsage(
    result.rows.map((value) => {
      const row = value as LabelColumns & {
        month: string;
        project_id: string;
        tenant_key: string;
        messages: string;
        input_tokens: string;
        output_tokens: string;
        counted_tokens: string;
      };
      return {
        month: row.month,
        projectId: row.project_id,
        tenantKey: row.tenant_key,
        messages: BigInt(row.messages),
        inputTokens: BigInt(row.input_tokens),
        outputTokens: BigInt(row.output_tokens),
        countedTokens: BigInt(row.counted_tokens),
        labels: labelsOf(row),
      };
    }),
    now,
  );
}

/**
 * Executions by tenant and connected tenants for the current and preceding
 * UTC month. Usage comes only from this organization's ledger rows;
 * grants only from its own projects. Labels are joined where the project
 * and tenant still exist.
 */
export async function getOrganizationTenantUsage(organizationId: string, now = new Date()) {
  const previousStart = usageQueryStart(now);
  const currentStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const [usage, grants] = await Promise.all([
    db.execute(sql`
      SELECT to_char(usage_meter_event.completed_at AT TIME ZONE 'UTC', 'YYYY-MM') AS month,
        usage_meter_event.project_id, usage_meter_event.tenant_key,
        count(*) FILTER (WHERE usage_meter_event.transport = 'rest')::text AS rest,
        count(*) FILTER (WHERE usage_meter_event.transport = 'mcp')::text AS mcp,
        count(DISTINCT usage_meter_event.subject_hash)::int AS end_users,
        embed_tenant.display_name AS tenant_name, project.name AS project_name
      FROM usage_meter_event
      LEFT JOIN project ON project.id = usage_meter_event.project_id
      LEFT JOIN embed_tenant
        ON embed_tenant.project_id = usage_meter_event.project_id
        AND embed_tenant.tenant_key = usage_meter_event.tenant_key
      WHERE usage_meter_event.organization_id = ${organizationId}
        AND usage_meter_event.completed_at >= ${previousStart.toISOString()}::timestamptz
        AND usage_meter_event.completed_at < ${now.toISOString()}::timestamptz
      GROUP BY 1, 2, 3, 7, 8
    `),
    db.execute(sql`
      SELECT tenant_mcp_grant.project_id, tenant_mcp_grant.tenant_key,
        bool_or(tenant_mcp_grant.created_at < ${currentStart.toISOString()}::timestamptz
          AND (tenant_mcp_grant.revoked_at IS NULL
            OR tenant_mcp_grant.revoked_at >= ${previousStart.toISOString()}::timestamptz)) AS previous,
        bool_or(tenant_mcp_grant.created_at < ${now.toISOString()}::timestamptz
          AND (tenant_mcp_grant.revoked_at IS NULL
            OR tenant_mcp_grant.revoked_at >= ${currentStart.toISOString()}::timestamptz)) AS current,
        embed_tenant.display_name AS tenant_name, project.name AS project_name
      FROM tenant_mcp_grant
      INNER JOIN project ON project.id = tenant_mcp_grant.project_id
      LEFT JOIN embed_tenant
        ON embed_tenant.project_id = tenant_mcp_grant.project_id
        AND embed_tenant.tenant_key = tenant_mcp_grant.tenant_key
      WHERE project.organization_id = ${organizationId}
        AND (tenant_mcp_grant.revoked_at IS NULL
          OR tenant_mcp_grant.revoked_at >= ${previousStart.toISOString()}::timestamptz)
      GROUP BY 1, 2, 5, 6
    `),
  ]);
  return summarizeTenantUsage(
    usage.rows.map((value) => {
      const row = value as LabelColumns & {
        month: string;
        project_id: string;
        tenant_key: string | null;
        rest: string;
        mcp: string;
        end_users: number;
      };
      return {
        month: row.month,
        projectId: row.project_id,
        tenantKey: row.tenant_key,
        rest: BigInt(row.rest),
        mcp: BigInt(row.mcp),
        endUsers: Number(row.end_users),
        labels: labelsOf(row),
      };
    }),
    grants.rows.map((value) => {
      const row = value as LabelColumns & {
        project_id: string;
        tenant_key: string;
        previous: boolean;
        current: boolean;
      };
      return {
        projectId: row.project_id,
        tenantKey: row.tenant_key,
        previous: row.previous,
        current: row.current,
        labels: labelsOf(row),
      };
    }),
    now,
  );
}
