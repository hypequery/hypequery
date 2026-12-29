import { z } from "zod";
import type { AnyDataset } from "@/lib/contracts";
import { readActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import { json } from "@/lib/organizations/access-request";
import { projectManagerRequest } from "@/lib/dataset-access/limit-request";
import { datasetIdentity } from "@/lib/dataset-access/rules";
import { readJson } from "@/lib/http/bounded-body";
import { DATASET_ACCESS_NOT_IN_PLAN, datasetAccessEnabled } from "./access";
import { createDatasetLimit, grantDataset } from "./store";

const bodySchema = z
  .object({
    // What the page showed: another tab may have changed the project since.
    projectId: z.string().min(1),
    dataset: z.string().min(1),
    groupId: z.string().min(1),
  })
  .strict();

/**
 * What limits a dataset, or opens a limited one to a group, for Owners and
 * Admins of an organisation with the entitlement: `POST /api/dataset-limits` and
 * `PUT /api/dataset-limits/:limit/groups/:group`. Undoing either is in
 * `lib/dataset-access/limit-handler.ts`.
 */
export async function handleLimitChange(
  request: Request,
  path: readonly string[],
): Promise<Response> {
  const manager = await projectManagerRequest(request);
  if (manager instanceof Response) return manager;
  const { actor, target } = manager;
  if (!(await datasetAccessEnabled(actor.organizationId)))
    return json({ error: DATASET_ACCESS_NOT_IN_PLAN }, 402);

  const [limitId, kind, groupId, ...rest] = path;
  if (request.method === "PUT" && limitId && kind === "groups" && groupId && !rest.length)
    return (await grantDataset(actor, limitId, groupId))
      ? json({ granted: true })
      : json({ error: "That limit or group isn't in this project." }, 404);
  if (request.method !== "POST" || limitId) return json({ error: "Not found." }, 404);

  const body = bodySchema.safeParse(await readJson(request));
  if (!body.success) return json({ error: "Choose a dataset and a group." }, 400);
  if (body.data.projectId !== actor.projectId)
    return json({ error: "You've switched project since this page opened. Reload it." }, 409);
  const live = await readActiveDeploymentContract(target);
  const datasets = (live?.deployment.datasets ?? []) as readonly AnyDataset[];
  const known = datasets.map(datasetIdentity);
  const dataset = known.find((candidate) => candidate.name === body.data.dataset);
  if (!dataset) return json({ error: "That dataset isn't in the published version." }, 404);
  switch (await createDatasetLimit(actor, dataset, known, body.data.groupId)) {
    case "no-group":
      return json({ error: "That group isn't in this organisation." }, 404);
    case "exists":
      return json({ error: "That dataset is already limited. Reload the page." }, 409);
    case "limited":
      return json({ limited: true }, 201);
  }
}
