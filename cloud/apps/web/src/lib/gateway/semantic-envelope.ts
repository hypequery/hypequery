import {
  CLOUD_SEMANTIC_EXECUTION_KIND,
  CLOUD_SEMANTIC_EXECUTION_VERSION,
  validateCloudSemanticExecutionRequest,
  type CloudSemanticExecutionPrincipal,
  type CloudSemanticExecutionRequest,
} from "@hypequery-app/execution-contract";
import type { ProtocolFieldVisibility } from "@hypequery/protocol";
import type { AnyDataset } from "@/lib/contracts";
import type { DatasetAccess } from "@/lib/dataset-access/member";
import { fieldVisibilityFor, fieldVisibilityOf } from "@/lib/embed-access/field-visibility";
import type { EmbedPermissionSetDatasets } from "@/lib/embed-access/types";
import { constraintFilter, type EmbedConstraint } from "@/lib/embed-tokens/constraints";

/**
 * The executor envelope for one dataset query, validated, as REST and MCP both
 * send it. Optional parts are sent only when set, so an ordinary request stays
 * byte-identical for an executor that predates them. Throws when the envelope
 * refuses what the caller asked for.
 */
export function semanticEnvelope(input: {
  readonly requestId: string;
  /** The project the caller was authenticated against. */
  readonly projectId: string;
  readonly activationRevision: string;
  readonly principal: CloudSemanticExecutionPrincipal | null;
  readonly tenantId?: string | undefined;
  /**
   * Every customer of a tenant-scoped dataset (decision 0022). It always travels
   * as a member's read: only the member paths ever set it.
   */
  readonly allCustomers?: boolean;
  /**
   * The datasets the caller may use (`lib/dataset-access`): `memberDatasetAccess`
   * for a member, read for this request, and `NOT_A_MEMBER` for anyone else.
   * Required, so no path to the executor can forget it. The data plane then
   * refuses a closed dataset, and any join into one, exactly as an unknown one.
   */
  readonly datasetAccess: DatasetAccess;
  /** An embedded end user's permission set, as Core's visibility record. */
  readonly fieldVisibility?: ProtocolFieldVisibility | undefined;
  /** An embedded end user's enforced filters, ANDed on by the data plane (RFC 0019). */
  readonly constraints?: readonly EmbedConstraint[];
  /** Set only by a draft route; live traffic never carries it. */
  readonly draftId?: string | undefined;
  /**
   * A longer deadline for background work (dashboard tiles); the
   * executor runs the query for the longer of this and the connection's limit.
   */
  readonly timeoutMs?: number | undefined;
  readonly operation: unknown;
}): CloudSemanticExecutionRequest {
  const constraints = input.constraints ?? [];
  const fieldVisibility = input.fieldVisibility ?? input.datasetAccess.visibility;
  return validateCloudSemanticExecutionRequest({
    kind: CLOUD_SEMANTIC_EXECUTION_KIND,
    version: CLOUD_SEMANTIC_EXECUTION_VERSION,
    requestId: input.requestId,
    target: { projectId: input.projectId },
    activationRevision: input.activationRevision,
    principal: input.principal,
    ...(input.tenantId === undefined ? {} : { tenantId: input.tenantId }),
    ...(input.allCustomers ? { customers: "all", caller: "member" } : {}),
    ...(fieldVisibility === undefined ? {} : { fieldVisibility }),
    ...(constraints.length === 0 ? {} : { constraints: constraints.map(constraintFilter) }),
    ...(input.draftId === undefined ? {} : { draftId: input.draftId }),
    ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
    operation: input.operation,
  });
}

/**
 * An end user's visibility record for the dataset they query, trimmed to what
 * the release has (`fieldVisibilityFor`). A name outside the release gets an
 * empty record, so it stays hidden.
 */
export function endUserFieldVisibility(
  datasets: readonly AnyDataset[],
  permission: EmbedPermissionSetDatasets,
  name: unknown,
): ProtocolFieldVisibility {
  const release = new Map(datasets.map((dataset) => [String(dataset.name), dataset]));
  const dataset = typeof name === "string" ? release.get(name) : undefined;
  return dataset ? fieldVisibilityFor(dataset, release, permission) : fieldVisibilityOf({});
}
