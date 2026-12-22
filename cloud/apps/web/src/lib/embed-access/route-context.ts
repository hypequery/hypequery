import { NextResponse } from "next/server";
import { readBoundedBody, RequestBodyTooLargeError } from "@/lib/http/bounded-body";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import { can, type Capability } from "@/lib/organizations/capabilities";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";
import {
  getDefaultDeploymentTarget,
  type ProvisionedDeploymentTarget,
} from "@/lib/projects/provisioning";

const noStoreHeaders = { "Cache-Control": "no-store" };

export function embedJson(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: noStoreHeaders });
}

/**
 * Resolves an app session to the project whose embed settings it may
 * read (`embed:view`) or change (`embed:manage`). Changes also require a
 * same-origin request. Returns a response to send instead when it may not.
 */
export async function embedRequestContext(
  request: Request,
  access: "view" | "manage",
  /** A further capability the change needs, beyond the embed one. */
  alsoRequire?: Capability,
): Promise<
  | {
      readonly projectId: string;
      readonly organizationId: string;
      readonly userId: string;
      /** The project's deployment target, for routes that also reach its gateway. */
      readonly target: ProvisionedDeploymentTarget;
    }
  | Response
> {
  if (access === "manage" && !isSameOriginRequest(request)) {
    return embedJson({ error: "Invalid request origin." }, 403);
  }
  const context = await getOrganizationRequestContext(request);
  if (!context) return embedJson({ error: "Select an organisation to continue." }, 401);
  if (!can(context.membership.role, access === "view" ? "embed:view" : "embed:manage")) {
    return embedJson(
      {
        error:
          access === "view"
            ? "Ask an organisation owner or admin for access to embedded chat settings."
            : "Ask an organisation owner or admin to change embedded chat settings.",
      },
      403,
    );
  }
  if (alsoRequire && !can(context.membership.role, alsoRequire)) {
    return embedJson({ error: "Ask an organisation owner or admin to make this change." }, 403);
  }
  const target = await getDefaultDeploymentTarget(context.organization.id, request.headers);
  if (!target) return embedJson({ error: "No project has been provisioned." }, 409);
  return {
    projectId: target.project.id,
    organizationId: context.organization.id,
    userId: context.session.user.id,
    target,
  };
}

/** Large enough for a permission set listing every field of 256 datasets. */
const MAX_BODY_BYTES = 1024 * 1024;

/** Parses a bounded JSON body, or answers 400 or 413. */
export async function readEmbedJson(request: Request): Promise<unknown | Response> {
  try {
    return JSON.parse(await readBoundedBody(request, MAX_BODY_BYTES));
  } catch (error) {
    return error instanceof RequestBodyTooLargeError
      ? embedJson({ error: "The request body is too large." }, 413)
      : embedJson({ error: "Send a JSON body." }, 400);
  }
}
