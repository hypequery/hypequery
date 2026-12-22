import { NextResponse } from "next/server";

import { UUID } from "@/lib/id-patterns";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import { can } from "@/lib/organizations/capabilities";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";

import type { UploadFailure, UploadScope } from "./service";

export const noStoreHeaders = { "Cache-Control": "no-store" };

export function uploadError(httpStatus: number, error: string, code?: string) {
  return NextResponse.json(code ? { error, code } : { error }, {
    status: httpStatus,
    headers: noStoreHeaders,
  });
}

export function failureResponse(outcome: UploadFailure) {
  return uploadError(outcome.httpStatus, outcome.message, outcome.code);
}

export function isUploadId(value: string) {
  return UUID.test(value);
}

/**
 * Resolves the member and their selected project for an upload route.
 * Changes need `connection:manage`, as saving a connection does; reading the
 * list needs `workspace:view`, like the rest of the project's setup.
 */
export async function uploadRouteScope(
  request: Request,
  { mutation }: { readonly mutation: boolean },
): Promise<{ readonly scope: UploadScope } | { readonly response: NextResponse }> {
  if (mutation && !isSameOriginRequest(request)) {
    return { response: uploadError(403, "Invalid request origin.") };
  }
  const context = await getOrganizationRequestContext(request);
  if (!context) return { response: uploadError(401, "Select an organisation to continue.") };
  if (mutation && !can(context.membership.role, "connection:manage")) {
    return {
      response: uploadError(403, "Ask an organisation owner or admin to upload files."),
    };
  }
  if (!can(context.membership.role, "workspace:view")) {
    return { response: uploadError(403, "Your role cannot view uploaded files.") };
  }
  const target = await getDefaultDeploymentTarget(context.organization.id, request.headers);
  if (!target) return { response: uploadError(409, "Create a project first.") };
  return {
    scope: {
      organizationId: context.organization.id,
      user: { id: context.session.user.id, email: context.session.user.email },
      target,
    },
  };
}
