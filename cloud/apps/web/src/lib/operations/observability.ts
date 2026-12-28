import { z } from "zod";

import { plural } from "@/lib/text/format";
import { actorCan, defineOperation, type OperationActor } from "./define";
import { OperationError } from "./errors";
import { record, uuid } from "./utils/shapes";

const optionalText = z.string().max(256).optional();
const records = z.array(record);

export const logsQuery = defineOperation({
  name: "logs.query",
  summary:
    "Search the project's request history, as far back as the organisation keeps it: who queried what, how long it took, and what failed.",
  scope: "project",
  capability: "workspace:view",
  destructive: false,
  http: { method: "GET", path: "/projects/{project}/logs" },
  input: z.object({
    project: z.string(),
    range: z
      .enum(["1h", "24h", "7d", "30d", "90d", "365d"])
      .optional()
      .describe(
        "How far back to look; 24h by default. A range longer than request logs are kept (retentionDays in the answer; 7 unless the organisation set its own) returns all that is kept.",
      ),
    status: z.enum(["success", "error"]).optional(),
    transport: z.enum(["rest", "mcp"]).optional(),
    source: z.enum(["api", "mcp", "app"]).optional(),
    target: z.enum(["published"]).optional().describe("Only Published traffic."),
    draft: uuid.optional().describe("Only this draft's staging traffic."),
    outcome: optionalText.describe("An outcome category, e.g. client_error."),
    dataset: optionalText,
    tenant: optionalText,
    q: optionalText.describe("Search request paths and failure codes."),
    cursor: z.string().max(512).optional().describe("From a previous nextCursor."),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  }),
  output: z.object({
    entries: records,
    summary: record,
    nextCursor: z.string().nullable(),
    retentionDays: z.number().int(),
  }),
  errors: [],
  handler: async ({ actor, project }, input) => {
    const [{ parseRequestLogQuery }, { getRequestLogOverview }, { readProjectRetentionDays }] =
      await Promise.all([
        import("@/lib/request-logs/query"),
        import("@/lib/request-logs/store"),
        import("@/lib/retention/store"),
      ]);
    const retentionDays = await readProjectRetentionDays(project.project.id, "requestLogs");
    // The page's own filter parser, given the filters as the page would.
    const query = parseRequestLogQuery(
      {
        range: input.range,
        status: input.status,
        transport: input.transport,
        source: input.source,
        target: input.target,
        draft: input.draft,
        outcome: input.outcome,
        dataset: input.dataset,
        tenant: input.tenant,
        q: input.q,
        cursor: input.cursor,
      },
      retentionDays,
    );
    const overview = await getRequestLogOverview(project.project.id, {
      ...query,
      limit: input.limit,
      ...(await logVisibility(actor)),
    });
    return { ...overview, retentionDays };
  },
});

/** What a viewer may see of logged requests: the same rules for the list and for one request. */
async function logVisibility(actor: OperationActor) {
  const { canViewRequestLogBodies } = await import("@/lib/request-logs/visibility");
  return {
    // Inputs can hold customers' filter values: only roles that may see them do.
    includeRequestBodies:
      canViewRequestLogBodies(actor.role) && actorCan(actor, "logs:view-bodies"),
    includeEndUserLabels: actorCan(actor, "embed:manage"),
  };
}

export const logsGet = defineOperation({
  name: "logs.get",
  summary:
    "Explain one answer by its request ID: the customer, end user (as a pseudonym), dataset, release and version, semantic query, timing and row count.",
  scope: "project",
  capability: "workspace:view",
  destructive: false,
  http: { method: "GET", path: "/projects/{project}/logs/{requestId}" },
  input: z.object({
    project: z.string(),
    requestId: z
      .string()
      // Operation errors carry their own `req_…` ID, which names no logged request.
      .uuid(
        'Give the gateway request ID: the UUID in x-hypequery-request-id or _meta["com.hypequery/requestId"]. An ID starting `req_` is an operation\'s own ID, not a logged request.',
      )
      .describe(
        "The x-hypequery-request-id header of a REST answer, or com.hypequery/requestId in an MCP result's _meta.",
      ),
  }),
  output: z.object({
    entry: record,
    retentionDays: z.number().int(),
  }),
  errors: ["REQUEST_NOT_FOUND"],
  handler: async ({ actor, project }, input) => {
    const [{ getRequestLogEntry }, { readProjectRetentionDays }] = await Promise.all([
      import("@/lib/request-logs/store"),
      import("@/lib/retention/store"),
    ]);
    const visibility = await logVisibility(actor);
    const [entry, retentionDays] = await Promise.all([
      getRequestLogEntry(project.project.id, input.requestId.toLowerCase(), visibility),
      readProjectRetentionDays(project.project.id, "requestLogs"),
    ]);
    if (!entry) {
      throw new OperationError(
        "REQUEST_NOT_FOUND",
        `No request ${input.requestId} in this project's last ${plural(retentionDays, "day")}.`,
      );
    }
    return { entry, retentionDays };
  },
});

export const usageGet = defineOperation({
  name: "usage.get",
  summary: "Show this month's queries by day and transport, per customer, and embedded chat usage.",
  scope: "organization",
  capability: "workspace:view",
  destructive: false,
  http: { method: "GET", path: "/org/usage" },
  input: z.object({}),
  output: z.object({
    queries: record,
    tenants: record,
    embedChat: record,
  }),
  errors: [],
  handler: async ({ actor }) => {
    const {
      getOrganizationUsageOverview,
      getOrganizationTenantUsage,
      getOrganizationEmbedChatUsage,
    } = await import("@/lib/usage-metering/store");
    const [queries, tenants, embedChat] = await Promise.all([
      getOrganizationUsageOverview(actor.organizationId),
      getOrganizationTenantUsage(actor.organizationId),
      getOrganizationEmbedChatUsage(actor.organizationId),
    ]);
    return { queries, tenants, embedChat };
  },
});

export const auditList = defineOperation({
  name: "audit.list",
  summary:
    "List the organisation's audit log: publishes, rollbacks, members, keys and connection changes.",
  scope: "organization",
  capability: "audit:read",
  entitlement: "audit-log-viewer",
  destructive: false,
  http: { method: "GET", path: "/org/audit" },
  input: z.object({
    cursor: z.string().max(512).optional().describe("From a previous nextCursor."),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  }),
  output: z.object({ events: records, nextCursor: z.string().nullable() }),
  errors: [],
  handler: async ({ actor }, input) => {
    const [{ decodeAuditCursor }, { readAuditLog }] = await Promise.all([
      import("@/lib/audit/store"),
      import("@/ee/audit-log/viewer"),
    ]);
    return readAuditLog(actor.organizationId, {
      cursor: decodeAuditCursor(input.cursor),
      limit: input.limit,
    });
  },
});
