import { randomUUID } from "node:crypto";
import { z } from "zod";

import { organizationHasEntitlement } from "@/lib/billing/organization-entitlements";
import { can } from "@/lib/organizations/capabilities";
import { resolveProjectTarget } from "@/lib/projects/project-target";
import {
  actorCan,
  type OperationActor,
  type OperationChannel,
  type OperationContext,
  type OperationDefinition,
} from "./define";
import { seesEveryDataset } from "@/lib/dataset-access/member";
import { limitedRefusal, needsEveryDataset } from "./dataset-limits";
import { OperationError, OPERATION_ERRORS, errorEnvelope, type ErrorEnvelope } from "./errors";
import { jsonSafe } from "./utils/json-safe";
import { validated } from "./utils/validate";

export function newRequestId(): string {
  return `req_${randomUUID().replaceAll("-", "")}`;
}

async function projectContext(actor: OperationActor, slug: unknown) {
  if (typeof slug !== "string")
    throw new OperationError("PROJECT_NOT_FOUND", "No project was named.");
  const resolution = await resolveProjectTarget(actor.organizationId, slug);
  if (resolution.status === "not-found") {
    throw new OperationError(
      "PROJECT_NOT_FOUND",
      `There is no project "${slug}" in this organisation.`,
    );
  }
  // A token limited to one project can't reach another; it reads as absent.
  const limit = actor.managementToken?.projectId;
  if (limit && resolution.target.project.id !== limit) {
    throw new OperationError(
      "PROJECT_NOT_FOUND",
      `There is no project "${slug}" this token may use.`,
    );
  }
  return resolution.target;
}

/**
 * Runs one operation for one member, whichever surface called it (`/v1`, the
 * connector): authorize with the member's live role, check the
 * organisation's plan includes the feature, validate the input,
 * confirm destructive changes, resolve the project, run, and parse the output
 * (as JSON can carry it) so a handler can never return fields its schema
 * doesn't declare.
 */
export async function runOperation(
  operation: OperationDefinition,
  actor: OperationActor,
  raw: Record<string, unknown>,
  options: {
    readonly requestId: string;
    readonly origin: string;
    readonly request?: Request;
    readonly channel?: OperationChannel;
  },
): Promise<unknown> {
  if (!actorCan(actor, operation.capability)) {
    throw new OperationError(
      "FORBIDDEN",
      actor.managementToken && can(actor.role, operation.capability)
        ? `This token isn't allowed to run ${operation.name}.`
        : `Your role can't run ${operation.name}.`,
    );
  }
  // A project-limited token reads the organisation but changes only its project.
  if (
    actor.managementToken?.projectId &&
    operation.scope === "organization" &&
    operation.http.method !== "GET" &&
    !operation.allowProjectLimitedTokens
  ) {
    throw new OperationError(
      "FORBIDDEN",
      `This token is limited to one project, so it can't run ${operation.name}.`,
    );
  }
  if (
    operation.entitlement &&
    !(await organizationHasEntitlement(actor.organizationId, operation.entitlement))
  ) {
    throw new OperationError(
      "PLAN_FEATURE_REQUIRED",
      `This organisation's plan doesn't include ${operation.name}.`,
    );
  }
  const input = validated(operation.input, raw, `The input for ${operation.name} is invalid.`);
  // `/v1` GET and DELETE input is the query string, where `confirm=true` is text.
  if (operation.destructive && raw.confirm !== true && raw.confirm !== "true") {
    throw new OperationError(
      "CONFIRMATION_REQUIRED",
      `${operation.name} needs confirmation: ${operation.summary}`,
    );
  }
  const base = {
    actor,
    requestId: options.requestId,
    origin: options.origin,
    ...(options.request ? { request: options.request } : {}),
    ...(options.channel ? { channel: options.channel } : {}),
  };
  const context =
    operation.scope === "project"
      ? { ...base, project: await projectContext(actor, raw.project) }
      : base;
  if (
    "project" in context &&
    needsEveryDataset(operation) &&
    !(await seesEveryDataset(context.project.project.id, actor.userId))
  )
    throw new OperationError("FORBIDDEN", limitedRefusal(operation));
  const result = await operation.handler(context as OperationContext<"project">, input);
  // Once for every operation: stored dates as ISO strings, usage counters as numbers.
  return operation.output.parse(jsonSafe(result));
}

/** Any failure as the envelope and its HTTP status; unexpected ones are logged and hidden. */
export function operationFailure(
  error: unknown,
  requestId: string,
): { readonly envelope: ErrorEnvelope; readonly status: number } {
  if (error instanceof OperationError) {
    return {
      envelope: errorEnvelope(error, requestId),
      status: OPERATION_ERRORS[error.code].status,
    };
  }
  console.error("Operation failed.", {
    requestId,
    error: error instanceof z.ZodError ? "output" : error,
  });
  return {
    envelope: errorEnvelope(new OperationError("INTERNAL", "The operation failed."), requestId),
    status: 500,
  };
}
