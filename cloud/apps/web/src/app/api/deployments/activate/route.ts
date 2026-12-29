import { readJson } from "@/lib/http/bounded-body";
import { SHA256_HEX } from "@/lib/id-patterns";
import { withVersionActivation } from "@/lib/control-plane/version-activation";
import { DeploymentActivationError } from "@hypequery/deployment";
import { z } from "zod";

import {
  postgresDeploymentActivationRegistry,
  type DeploymentActivationRefusal,
} from "@/lib/control-plane/postgres";
import { canAccessDeploymentTarget } from "@/lib/control-plane/policy";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";
import { NEEDS_EVERY_DATASET_TO_PUBLISH, seesEveryDataset } from "@/lib/dataset-access/member";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";
import { activationErrorResponse, noStoreJson } from "@/lib/deployments/activation-response";
import { markDeploymentOperationLive } from "@/lib/control-plane/deployment-operations";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const identitySchema = z.string().regex(SHA256_HEX);
const activationSchema = z
  .object({
    releaseIdentity: identitySchema,
    expectedRevision: identitySchema.nullable(),
  })
  .strict();
const json = noStoreJson;

const ACTIVATION_REFUSAL_MESSAGES: Record<DeploymentActivationRefusal, string> = {
  "revision-changed": "The active deployment changed. Refresh and try again.",
  "draft-release":
    "This release was saved to a draft and has never been published. Publish it from the draft's review.",
  ownership:
    "This release was authored somewhere else than the live model, so it can't replace it from here.",
  "version-missing": "That version no longer names this release. Refresh and try again.",
  "draft-changed": "The draft changed. Refresh and try again.",
};

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return json({ error: "Invalid request origin." }, 403);
  }

  const context = await getOrganizationRequestContext(request);
  if (!context) {
    return json({ error: "Sign in to manage deployments." }, 401);
  }
  if (!canAccessDeploymentTarget(context.membership.role, "activate")) {
    return json({ error: "Ask an organisation owner or admin to manage deployments." }, 403);
  }

  const target = await getDefaultDeploymentTarget(context.organization.id, request.headers);
  if (!target) {
    return json({ error: "Deployment target not found." }, 404);
  }
  if (!(await seesEveryDataset(target.project.id, context.session.user.id))) {
    return json({ error: NEEDS_EVERY_DATASET_TO_PUBLISH }, 403);
  }

  const parsed = activationSchema.safeParse(await readJson(request));
  if (!parsed.success) {
    return json({ error: "Enter valid deployment activation details." }, 400);
  }

  try {
    const result = await withVersionActivation({ userId: context.session.user.id }, () =>
      postgresDeploymentActivationRegistry.activate({
        target: target.target,
        ...parsed.data,
      }),
    );
    if (result.status === "conflict") {
      return json(
        {
          error: ACTIVATION_REFUSAL_MESSAGES[result.reason],
          reason: result.reason,
          current: result.current,
        },
        409,
      );
    }
    await markDeploymentOperationLive(parsed.data.releaseIdentity).catch((operationError) => {
      console.error("Could not update deployment operation.", operationError);
    });
    return json(
      { status: result.status, activation: result.activation },
      result.status === "activated" ? 201 : 200,
    );
  } catch (error) {
    if (error instanceof DeploymentActivationError) {
      return activationErrorResponse(error);
    }
    console.error("Deployment activation failed.", error);
    return json({ error: "Could not update the active deployment." }, 500);
  }
}
