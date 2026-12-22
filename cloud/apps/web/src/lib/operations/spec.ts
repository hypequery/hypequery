import { z } from "zod";

import type { OperationDefinition } from "./define";
import {
  ERROR_CATEGORIES,
  OPERATION_ERRORS,
  errorDocsUrl,
  type OperationErrorCode,
} from "./errors";
import { OPERATIONS } from "./registry";

/** Errors every operation can return, whatever its handler raises. */
const COMMON_ERRORS: readonly OperationErrorCode[] = [
  "UNAUTHENTICATED",
  "FORBIDDEN",
  "INVALID_REQUEST_ORIGIN",
  "INVALID_INPUT",
  "INTERNAL",
];
const PROJECT_ERRORS: readonly OperationErrorCode[] = ["PROJECT_NOT_FOUND"];

function errorsFor(operation: OperationDefinition): OperationErrorCode[] {
  return [
    ...new Set([
      ...COMMON_ERRORS,
      ...(operation.scope === "project" ? PROJECT_ERRORS : []),
      ...(operation.destructive ? (["CONFIRMATION_REQUIRED"] as const) : []),
      ...(operation.entitlement ? (["PLAN_FEATURE_REQUIRED"] as const) : []),
      ...operation.errors,
    ]),
  ].sort();
}

/**
 * `operations-v1.json`: every operation's route, permission and JSON Schemas,
 * and the error catalog. Committed at the repository root as
 * `specs/cloud-api/operations-v1.json`, which `@hypequery/cloud-client` and
 * the CLI's `cloud` commands are generated from.
 */
export function operationsSpec(operations: readonly OperationDefinition[] = OPERATIONS) {
  return {
    kind: "hypequery-cloud-operations",
    version: 1,
    basePath: "/v1",
    operations: operations.map((operation) => ({
      name: operation.name,
      summary: operation.summary,
      scope: operation.scope,
      capability: operation.capability,
      destructive: operation.destructive,
      connector: operation.surfaces?.connector !== false,
      http: operation.http,
      input: z.toJSONSchema(operation.input, { io: "input" }),
      output: z.toJSONSchema(operation.output, { io: "output" }),
      errors: errorsFor(operation),
    })),
    errorCategories: ERROR_CATEGORIES,
    errors: Object.fromEntries(
      Object.entries(OPERATION_ERRORS).map(([code, spec]) => [
        code,
        { ...spec, docsUrl: errorDocsUrl(code as OperationErrorCode) },
      ]),
    ),
  };
}
