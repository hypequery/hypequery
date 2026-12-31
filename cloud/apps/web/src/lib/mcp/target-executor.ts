import { DEFAULT_QUERY_LIMIT, type MCPToolExecutor } from "@hypequery/mcp";
import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";

import type { ActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import { datasetShape } from "@/lib/analyses/run-query";
import { gatewayLimiterIdentity } from "@/lib/limits/execution-limiter";
import { createGatewayInvocationRecord } from "@/lib/request-logs/gateway-recorder";
import type { RequestLogOperation } from "@/lib/request-logs/model";
import type { McpPrincipalContext } from "./authorization";
import { withCustomerContext } from "../mcp-catalog/customer-context";
import { createMcpGatewayExecutor, readsAllCustomers } from "../mcp-catalog/discovery";
import { getAuthorizedDiscoveryExecutor } from "./discovery-cache";
import { createRemoteMcpExecutor } from "./execution";
import { withSchemaNotes } from "./schema-notes";
import { memberDatasetAccess, narrowedFor, NOT_A_MEMBER } from "@/lib/dataset-access/member";

/** The tool each logged MCP operation was, as its request-history path. */
const MCP_TOOL_PATHS: Readonly<
  Record<Exclude<RequestLogOperation, "access" | "event-query">, string>
> = {
  "dataset-query": "/query_dataset",
  "dataset-list": "/list_datasets",
  "dataset-schema": "/get_dataset_schema",
};

export interface TargetDataExecutorInput {
  readonly request: Request;
  readonly target: ProtocolDeploymentReleaseTarget;
  readonly snapshot: ActiveDeploymentContract | undefined;
  /** Who is asking. Absent only when discovery is reached without one: an empty catalog. */
  readonly principal: McpPrincipalContext | undefined;
  readonly signal: AbortSignal;
  readonly draftId?: string;
}

/**
 * The data tools for one target and one principal: discovery narrowed to what
 * the principal may see (a member's closed datasets left out), schema notes, and execution through the executor
 * with limits, metering and request logs.
 *
 * Shared by the per-project MCP endpoints and the member connector,
 * so a query is authorized, limited and logged the same way whichever URL it
 * arrived on.
 */
export async function createTargetDataExecutor(
  input: TargetDataExecutorInput,
): Promise<MCPToolExecutor> {
  const { principal } = input;
  // A member, by session or by their own OAuth grant; an API key names no user, and a
  // customer's user isn't one of the organisation's members.
  const member = principal?.user && !principal.endUser ? principal.user : undefined;
  const datasetAccess =
    member && principal && input.snapshot
      ? await memberDatasetAccess(
          { projectId: principal.projectId, userId: member.userId },
          input.snapshot.deployment,
        )
      : NOT_A_MEMBER;
  const snapshot = input.snapshot && narrowedFor(input.snapshot, datasetAccess);
  const catalog = createMcpGatewayExecutor(
    snapshot,
    principal,
    getAuthorizedDiscoveryExecutor,
    input.draftId,
  );
  if (!snapshot || !principal) return catalog;
  const projectId = principal.projectId;
  // Decision 0024 §3–§4: an end user's `list_datasets` carries the project's
  // all-customers note and their own customer's note. The tenant is the one
  // the verified token names, never a request field, which is why a key that
  // asserts a tenant by header gets none. Added after the discovery cache, so
  // a cached catalog never holds a note.
  const endUserTenant = principal.endUser ? principal.tenantId : undefined;
  const discovery =
    endUserTenant === undefined
      ? catalog
      : withCustomerContext(catalog, async () => {
          const [{ readCustomerContext }, { composeCustomerContext }] = await Promise.all([
            import("@/lib/customer-context/store"),
            import("@/lib/customer-context/prompt"),
          ]);
          return composeCustomerContext(
            await readCustomerContext({ projectId, tenantKey: endUserTenant }),
          );
        });
  // Decision 0022: a member reads tenant-scoped datasets across every customer.
  const allCustomersDatasets = readsAllCustomers(principal)
    ? new Set(
        snapshot.deployment.datasets
          .filter(
            (dataset) =>
              dataset.tenant.kind === "required" || dataset.endpoint?.tenant.kind === "required",
          )
          .map((dataset) => String(dataset.name)),
      )
    : undefined;
  // Decision 0024 §1: the release's business context is the organisation's
  // own notes, so its glossary reaches internal callers only, as
  // `get_business_context` does (`createAuthorizedDiscoveryExecutor`).
  const internal = principal.tenantId === undefined && principal.endUser === undefined;
  const annotated = withSchemaNotes(discovery, {
    contract: snapshot.deployment,
    audience: principal.endUser ? "end-user" : "member",
    // The release's ledger and business context, as the Published assistant reads them.
    loadNotes: async () => {
      const [{ readPublishedLedger }, { protocolContextToBusinessProfile }] = await Promise.all([
        import("@/lib/semantic-draft/evidence/ledger-store"),
        import("@/lib/semantic-draft/draft/business-context"),
      ]);
      return {
        // Claims about the model are prose, so a member with a closed dataset gets none.
        ledger: snapshot.limitedForMember
          ? []
          : await readPublishedLedger(projectId, snapshot.releaseIdentity),
        profile: internal ? protocolContextToBusinessProfile(snapshot.businessContext) : {},
      };
    },
  });
  return createRemoteMcpExecutor(annotated, {
    activationRevision: snapshot.activationRevision,
    ...(input.draftId ? { draftId: input.draftId } : {}),
    principal: {
      subject:
        principal.principal.subject ??
        (principal.actor.kind === "session"
          ? principal.actor.userId
          : principal.actor.credentialId),
      roles: principal.principal.roles ?? [],
      scopes: principal.principal.scopes ?? [],
    },
    tenantId: principal.tenantId,
    shapeOf: (dataset) => datasetShape(snapshot.deployment, dataset),
    datasetFacts: (dataset) => {
      const found = snapshot.deployment.datasets.find((item) => String(item.name) === dataset);
      if (!found) return undefined;
      const max = found.limits?.maxResultSize;
      return {
        ...(found.timeField === undefined ? {} : { timeKey: String(found.timeField) }),
        defaultLimit: max === undefined ? DEFAULT_QUERY_LIMIT : Math.min(DEFAULT_QUERY_LIMIT, max),
      };
    },
    ...(allCustomersDatasets ? { allCustomersDatasets } : {}),
    datasetAccess,
    ...(principal.tenantRemedy ? { tenantRemedy: principal.tenantRemedy } : {}),
    signal: input.signal,
    // One end user can't drain the bucket of the credential they act under.
    limiterIdentity: gatewayLimiterIdentity(
      principal.projectId,
      principal.endUser && principal.actor.kind === "credential"
        ? {
            kind: "embed",
            credentialId: principal.actor.credentialId,
            subject: principal.endUser.subject,
          }
        : principal.actor,
    ),
    ...(principal.endUser && principal.actor.kind === "credential"
      ? {
          fallbackLimiterIdentity: gatewayLimiterIdentity(principal.projectId, principal.actor),
        }
      : {}),
    ...(principal.endUser
      ? {
          endUser: {
            datasets: snapshot.deployment.datasets,
            permission: principal.endUser.permission,
            constraints: principal.endUser.constraints,
          },
        }
      : {}),
    projectId: principal.projectId,
    incomingTraceparent: input.request.headers.get("traceparent"),
    ...(principal.user === undefined ? {} : { user: principal.user }),
    createInvocation: ({ requestId, traceId, datasetName, operation }) =>
      createGatewayInvocationRecord(
        {
          requestId,
          traceId,
          projectId: principal.projectId,
          transport: "mcp",
          operation,
          datasetName,
          // A draft has no activation; its release identity is logged instead.
          activationRevision: input.draftId ? null : snapshot.activationRevision,
          releaseIdentity: snapshot.releaseIdentity,
          method: "MCP",
          path: MCP_TOOL_PATHS[operation],
          cacheStatus: "not-applicable",
          actorKind: principal.actor.kind,
          actorId:
            principal.actor.kind === "session"
              ? principal.actor.userId
              : principal.actor.credentialId,
          tenantId: principal.tenantId,
          ...(operation === "dataset-query" &&
          datasetName !== null &&
          allCustomersDatasets?.has(datasetName)
            ? { allCustomers: true }
            : {}),
          tenantMcpGrantId: principal.endUser?.tenantMcpGrantId ?? null,
          ...(input.draftId ? { draftId: input.draftId } : {}),
        },
        { endUserSubject: principal.endUser?.subject },
      ),
  });
}
