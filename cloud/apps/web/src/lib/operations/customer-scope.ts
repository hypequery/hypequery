import { z } from "zod";

import { samplePolicySchema } from "@hypequery/onboard-engine/sample-policy";
import { defineOperation } from "./define";
import { OperationError } from "./errors";

/**
 * Project data settings as registry operations: which live
 * datasets are scoped to a customer, and which column values the assistant
 * may see.
 */

const customerScopeShape = z.object({
  live: z.boolean().describe("false until the project has a published release."),
  datasets: z.array(
    z.object({
      dataset: z.string(),
      scoped: z.boolean().describe("Each request names a customer and sees only its rows."),
      scopedBy: z.string().nullable(),
      candidate: z
        .string()
        .nullable()
        .describe(
          "A customer-looking column the dataset exposes without being scoped by it, or with via, the key linking it to a scoped dataset.",
        ),
      via: z
        .object({ dataset: z.string(), customerColumn: z.string().nullable() })
        .nullable()
        .describe(
          "The customer-scoped dataset its rows belong to when it has no customer column of its own; every customer reads every row until it is scoped.",
        ),
      shared: z
        .boolean()
        .describe("Deprecated: always false. Datasets are no longer confirmed as shared."),
    }),
  ),
  unsettled: z.number().int().describe("How many datasets are flagged, with a candidate column."),
});

type ProjectTarget = Parameters<
  typeof import("@/lib/control-plane/active-contract").readActiveDeploymentContract
>[0];

async function customerScopes(target: ProjectTarget, projectId: string) {
  const [{ readActiveDeploymentContract }, { readProjectTables }, scope] = await Promise.all([
    import("@/lib/control-plane/active-contract"),
    import("@/lib/customer-access/project-tables-store"),
    import("@/lib/customer-access/contract-customer-scope"),
  ]);
  const [active, scanned] = await Promise.all([
    readActiveDeploymentContract(target),
    readProjectTables(projectId),
  ]);
  if (!active) return { live: false, datasets: [], unsettled: 0 };
  const datasets = scope.contractCustomerScope(active.deployment, scanned);
  return {
    live: true,
    datasets: datasets.map((dataset) => ({ ...dataset, shared: false })),
    unsettled: scope.flaggedCustomerScope(datasets).length,
  };
}

export const customerScopeList = defineOperation({
  name: "customerScope.list",
  summary:
    "List each live dataset's customer scope, and the ones flagged for exposing a customer column without being scoped by it.",
  scope: "project",
  capability: "workspace:view",
  destructive: false,
  http: { method: "GET", path: "/projects/{project}/onboarding/customer-scope" },
  input: z.object({ project: z.string() }),
  output: customerScopeShape,
  errors: [],
  handler: async ({ project }) => customerScopes(project.target, project.project.id),
});

/**
 * Kept because the CLI and the cloud client shipped it: it always refuses, so
 * a caller learns the choice is gone instead of believing it was recorded.
 */
export const customerScopeConfirmShared = defineOperation({
  name: "customerScope.confirmShared",
  summary:
    "Deprecated: always refused. Datasets are no longer confirmed as shared; set a tenant key to scope one to each customer.",
  scope: "project",
  capability: "deployment:publish",
  destructive: true,
  http: { method: "POST", path: "/projects/{project}/onboarding/customer-scope/confirm" },
  surfaces: { connector: false },
  input: z.object({ project: z.string(), dataset: z.string().min(1).max(128) }),
  output: customerScopeShape,
  errors: ["NOTHING_TO_CONFIRM"],
  handler: async (_context, input) => {
    throw new OperationError(
      "NOTHING_TO_CONFIRM",
      `Nothing was recorded for ${input.dataset}: datasets are no longer confirmed as shared. A dataset without a tenant key only shows a warning.`,
    );
  },
});

export const samplePolicyGet = defineOperation({
  name: "samplePolicy.get",
  summary:
    "Read which columns' sample values the assistant may see: all, only those not detected as sensitive, or none, with per-column overrides.",
  scope: "project",
  capability: "deployment:publish",
  destructive: false,
  http: { method: "GET", path: "/projects/{project}/sample-policy" },
  input: z.object({ project: z.string() }),
  output: z.object({ policy: samplePolicySchema }),
  errors: [],
  handler: async ({ project }) => {
    const { readSamplePolicy } = await import("@/lib/clickhouse/sample-policy-store");
    return { policy: await readSamplePolicy(project.project.id) };
  },
});

export const samplePolicySet = defineOperation({
  name: "samplePolicy.set",
  summary: "Set which columns' sample values the assistant may see.",
  scope: "project",
  capability: "connection:manage",
  destructive: false,
  http: { method: "PUT", path: "/projects/{project}/sample-policy" },
  // A model never widens what it is shown: people set this, in the dashboard or the CLI.
  surfaces: { connector: false },
  input: z.object({ project: z.string(), policy: samplePolicySchema }),
  output: z.object({ policy: samplePolicySchema }),
  errors: [],
  handler: async ({ project }, input) => {
    const { saveSamplePolicy } = await import("@/lib/clickhouse/sample-policy-store");
    await saveSamplePolicy(project.project.id, input.policy);
    return { policy: input.policy };
  },
});
