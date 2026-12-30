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
          "The customer-scoped dataset its rows belong to when it has no customer column of its own; every customer reads every row until it is scoped or confirmed shared.",
        ),
      shared: z.boolean().describe("A member confirmed it is the same for every customer."),
    }),
  ),
  unsettled: z.number().int().describe("Flagged datasets nobody has settled yet."),
});

type ProjectTarget = Parameters<
  typeof import("@/lib/control-plane/active-contract").readActiveDeploymentContract
>[0];

async function customerScopes(target: ProjectTarget, projectId: string) {
  const [{ readActiveDeploymentContract }, { readSharedDatasets }, { readProjectTables }, scope] =
    await Promise.all([
      import("@/lib/control-plane/active-contract"),
      import("@/lib/customer-access/shared-datasets-store"),
      import("@/lib/customer-access/project-tables-store"),
      import("@/lib/customer-access/contract-customer-scope"),
    ]);
  const [active, shared, scanned] = await Promise.all([
    readActiveDeploymentContract(target),
    readSharedDatasets(projectId),
    readProjectTables(projectId),
  ]);
  if (!active) return { live: false, datasets: [], unsettled: 0 };
  const datasets = scope.contractCustomerScope(active.deployment, shared, scanned);
  return { live: true, datasets, unsettled: scope.unsettledCustomerScope(datasets).length };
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

export const customerScopeConfirmShared = defineOperation({
  name: "customerScope.confirmShared",
  summary:
    "Record that a flagged dataset is the same for every customer, so it stays unscoped on purpose. Only the user can decide this.",
  scope: "project",
  capability: "deployment:publish",
  destructive: true,
  http: { method: "POST", path: "/projects/{project}/onboarding/customer-scope/confirm" },
  input: z.object({ project: z.string(), dataset: z.string().min(1).max(128) }),
  output: customerScopeShape,
  errors: ["NOTHING_TO_CONFIRM"],
  handler: async ({ project, actor }, input) => {
    const before = await customerScopes(project.target, project.project.id);
    // Only a dataset flagged in the live release, for the column it was flagged by.
    const scope = before.datasets.find((item) => item.dataset === input.dataset);
    if (!scope?.candidate) {
      throw new OperationError(
        "NOTHING_TO_CONFIRM",
        `${input.dataset} isn't flagged in the live release.`,
      );
    }
    const { confirmSharedDataset } = await import("@/lib/customer-access/shared-datasets-store");
    await confirmSharedDataset({
      projectId: project.project.id,
      dataset: scope.dataset,
      column: scope.candidate,
      userId: actor.userId,
    });
    return customerScopes(project.target, project.project.id);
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
