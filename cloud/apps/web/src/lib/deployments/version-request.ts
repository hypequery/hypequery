import { can } from "@/lib/organizations/capabilities";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import {
  NEEDS_EVERY_DATASET,
  NEEDS_EVERY_DATASET_TO_PUBLISH,
  seesEveryDataset,
} from "@/lib/dataset-access/member";
import { noStoreJson as json } from "./activation-response";
export type VersionParams = { params: Promise<{ version: string }> };
export async function authorizeVersionRequest(
  request: Request,
  mutation: boolean,
  /**
   * The request shows a version's whole model, or changes the live one, so
   * every dataset must be open to the member.
   */
  { wholeModel = false }: { readonly wholeModel?: boolean | "publish" } = {},
) {
  if (
    !isSameOriginRequest(request) &&
    (mutation || request.headers.get("sec-fetch-site") !== "same-origin")
  )
    return { response: json({ error: "Invalid request origin." }, 403) } as const;
  const context = await getOrganizationRequestContext(request);
  if (!context) return { response: json({ error: "Sign in to manage versions." }, 401) } as const;
  if (!can(context.membership.role, "deployment:publish"))
    return { response: json({ error: "Your role cannot manage versions." }, 403) } as const;
  const target = await getDefaultDeploymentTarget(context.organization.id, request.headers);
  if (!target) return { response: json({ error: "Deployment target not found." }, 404) } as const;
  const userId = context.session.user.id;
  if (wholeModel && !(await seesEveryDataset(target.project.id, userId)))
    return {
      response: json(
        {
          error: wholeModel === "publish" ? NEEDS_EVERY_DATASET_TO_PUBLISH : NEEDS_EVERY_DATASET,
        },
        403,
      ),
    } as const;
  return { context, target, userId } as const;
}
