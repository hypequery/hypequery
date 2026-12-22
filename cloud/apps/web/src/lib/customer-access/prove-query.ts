import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import { customerScoped } from "@/lib/semantic-draft/evidence/customer-scope";
import { scopedByColumn } from "@/lib/customer-access/contract-customer-scope";
import type { EmbedStoredPermissionDatasets, EmbedVisibleFields } from "@/lib/embed-access/types";

type Dataset = ProtocolDeploymentContractAnyVersion["datasets"][number];

export interface ProvingQuery {
  readonly dataset: string;
  /** The dataset's endpoint path on the customer origin. */
  readonly path: string;
  /** The column each customer's rows are filtered by, when the contract names it. */
  readonly tenantColumn: string | null;
  readonly body: {
    readonly dimensions?: readonly string[];
    readonly measures?: readonly string[];
    readonly limit: number;
  };
}

const visible = (fields: EmbedVisibleFields, name: string) =>
  fields === "*" || fields.includes(name);

/**
 * The one query Prove it runs: on the first customer-scoped dataset the
 * permission set covers, grouping by a dimension it shows and summing a
 * measure it shows, so the answer has a row per value and its count means
 * something. `no-scoped-dataset` when the release scopes nothing, and
 * `not-covered` (naming the first scoped one) when the set covers none.
 */
export function provingQuery(
  deployment: ProtocolDeploymentContractAnyVersion,
  permissions: EmbedStoredPermissionDatasets,
):
  | { readonly ok: true; readonly query: ProvingQuery }
  | { readonly ok: false; readonly reason: "no-scoped-dataset" }
  | { readonly ok: false; readonly reason: "not-covered"; readonly dataset: string } {
  const scoped = deployment.datasets.filter(
    (dataset): dataset is Dataset & { endpoint: { path: string } } =>
      Boolean(dataset.endpoint?.path) && customerScoped(dataset),
  );
  if (scoped.length === 0) return { ok: false, reason: "no-scoped-dataset" };
  for (const dataset of scoped) {
    const name = String(dataset.name);
    const fields = permissions === "*" ? { dimensions: "*", measures: "*" } : permissions[name];
    if (!fields) continue;
    const dimension = dataset.dimensions
      .map((item) => String(item.name))
      .find((item) => visible(fields.dimensions as EmbedVisibleFields, item));
    const measure = dataset.measures
      .map((item) => String(item.name))
      .find((item) => visible(fields.measures as EmbedVisibleFields, item));
    if (!dimension && !measure) continue;
    return {
      ok: true,
      query: {
        dataset: name,
        path: dataset.endpoint.path,
        tenantColumn: scopedByColumn(dataset),
        body: {
          ...(dimension ? { dimensions: [dimension] } : {}),
          ...(measure ? { measures: [measure] } : {}),
          limit: 100,
        },
      },
    };
  }
  return { ok: false, reason: "not-covered", dataset: String(scoped[0]!.name) };
}
