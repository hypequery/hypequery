import type { AgentSafeCatalog } from "@hypequery/datasets";
import type {
  ProtocolDeploymentContractAnyVersion,
  ProtocolDeploymentReleaseTarget,
} from "@hypequery/protocol";
import { projectProtocolTarget, protocolNameOfTarget } from "@/lib/projects/protocol-target";
import { datasetShape } from "@/lib/analyses/run-query";
import type { ActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import type { EmbedAuthentication } from "@/lib/embed-tokens/authenticate";
import { authenticateEndUserRequest, refuseEndUserRequest } from "@/lib/end-user-auth/request";
import { executorSupports } from "@/lib/execution/executor-capabilities";
import { embedChatCatalog } from "./catalog";
import { endUserDashboardCatalog } from "./dashboard-catalog";

const noStore = { "Cache-Control": "no-store" };
const error = (status: number, code: string, message: string) =>
  Response.json({ error: { code, message } }, { status, headers: noStore });

export interface EmbedCatalogDependencies {
  readonly authenticate?: (
    request: Request,
    target: ProtocolDeploymentReleaseTarget,
  ) => Promise<EmbedAuthentication>;
  readonly readContract?: (
    target: ProtocolDeploymentReleaseTarget,
  ) => Promise<ActiveDeploymentContract | undefined>;
  readonly readPermissionSet?: (
    projectId: string,
    permissionSetId: string,
  ) => Promise<{
    readonly starterPrompts: readonly string[];
    readonly allowExport: boolean;
    readonly showQuery: boolean;
  } | null>;
}

/**
 * What the end user's answer controls and analyses may offer: the
 * datasets and fields the assistant's catalog has for them, narrowed by the
 * permission set exactly as the chat's is, with each field's label and
 * format, and the permission set's switches (export, show query, starter
 * prompts). A hidden dataset or field is absent, never marked hidden.
 */
export function endUserCatalog(
  deployment: ProtocolDeploymentContractAnyVersion,
  catalog: AgentSafeCatalog,
) {
  return catalog.datasets.map((dataset) => {
    const shape = datasetShape(deployment, dataset.name);
    return {
      name: dataset.name,
      description: dataset.description,
      timeDimension: dataset.timeDimension,
      dimensions: dataset.dimensions.map((dimension) => ({
        name: dimension.name,
        ...(dimension.label ? { label: dimension.label } : {}),
        type: dimension.type,
        groupable: dimension.groupable,
        filterable: dimension.filterable,
        time: shape?.timeDimensions.has(dimension.name) ?? false,
      })),
      measures: dataset.measures.map((measure) => ({
        name: measure.name,
        ...(measure.label ? { label: measure.label } : {}),
        ...(shape?.formats[measure.name] ? { format: shape.formats[measure.name] } : {}),
        additive: shape?.additive?.has(measure.name) ?? false,
      })),
      filters: dataset.filters.map((filter) => ({
        name: filter.name,
        ...(filter.label ? { label: filter.label } : {}),
        type: filter.type,
        operators: filter.operators,
      })),
    };
  });
}

/** `GET /embed/catalog`, behind an end-user token. */
export async function handleEmbedCatalogRequest(
  request: Request,
  /** The live gateway target the URL names (`liveGatewayTarget`). */
  requestedTarget: ProtocolDeploymentReleaseTarget,
  dependencies: EmbedCatalogDependencies = {},
): Promise<Response> {
  if (request.method !== "GET")
    return error(405, "HQ_CLOUD_METHOD_NOT_ALLOWED", "Use GET to read the catalog.");
  let target: ProtocolDeploymentReleaseTarget;
  try {
    const protocolName = protocolNameOfTarget(requestedTarget);
    if (protocolName === null) throw new Error("Not a project target.");
    target = projectProtocolTarget(protocolName);
  } catch {
    return error(404, "HQ_CLOUD_GATEWAY_NOT_FOUND", "Gateway resource not found.");
  }
  const endUser = await (dependencies.authenticate ?? authenticateEndUserRequest)(request, target);
  if (!endUser.ok) return refuseEndUserRequest(endUser, request);

  const readPermissionSet =
    dependencies.readPermissionSet ??
    (async (projectId: string, permissionSetId: string) =>
      (await import("@/lib/embed-access/store")).readEmbedPermissionSet(
        projectId,
        permissionSetId,
      ));
  const permissionSet = await readPermissionSet(
    endUser.credential.projectId,
    endUser.permissionSet.id,
  );
  if (!permissionSet)
    return refuseEndUserRequest(
      {
        ok: false,
        reason: "tenant-forbidden",
        refusal: {
          code: "HQ_CLOUD_ACCESS_PERMISSION_SET_MISSING",
          projectId: endUser.credential.projectId,
          credentialId: endUser.credential.credentialId,
          tenantId: endUser.tenantId,
          subject: endUser.subject,
        },
      },
      request,
    );

  const readContract =
    dependencies.readContract ??
    (await import("@/lib/control-plane/active-contract")).readActiveDeploymentContract;
  const [active, relationshipMeasures] = await Promise.all([
    readContract(target),
    executorSupports("relationship-measures"),
  ]);
  const catalog = active
    ? embedChatCatalog(active.deployment, endUser.principal, endUser.permissionSet.datasets, {
        relationshipMeasures,
      })
    : null;
  const datasets = active && catalog ? endUserCatalog(active.deployment, catalog) : [];
  // The dashboard's fields and filters, for the SDK's tile editor and filter bar.
  const dashboard =
    active && catalog
      ? endUserDashboardCatalog(active.deployment, catalog, {
          joinedMeasures: relationshipMeasures,
        })
      : { fields: [], filters: [] };
  return Response.json(
    {
      datasets,
      dashboard,
      permissions: {
        starterPrompts: permissionSet.starterPrompts,
        allowExport: permissionSet.allowExport,
        showQuery: permissionSet.showQuery,
      },
    },
    { headers: noStore },
  );
}
