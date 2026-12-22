import {
  DEFAULT_PROTOCOL_DEPLOYMENT_LIMITS,
  type ProtocolDeploymentDatasetAnyVersion,
} from "@hypequery/protocol";
import { z } from "zod";
import { DATASET_LIMIT_KEYS, parsePositiveWhole, type AccessEdit } from "../contract/access-input";
import type { GateIssue } from "../checks/gate-types";

import { editText as text } from "./item-edits";
const claims = z.array(text).max(DEFAULT_PROTOCOL_DEPLOYMENT_LIMITS.maxDatasetItems);
export const accessEditSchema = z
  .object({
    tenantRequired: z.boolean(),
    tenantField: text,
    limits: z
      .object({ maxDimensions: text, maxMeasures: text, maxFilters: text, maxResultSize: text })
      .strict(),
    endpoint: z
      .object({
        roles: claims,
        scopes: claims,
        tenantKind: z.enum(["required", "optional", "not-required"]),
        tenantMode: z.enum(["auto-inject", "manual"]),
        tenantColumn: text,
        maxLimit: text,
        cacheTtlMs: text,
      })
      .strict()
      .optional(),
  })
  .strict();

/** Compose with measure edits, then run Core/schema gates once on the entire candidate. */
export function applyAccessEdit(
  dataset: ProtocolDeploymentDatasetAnyVersion,
  edit: AccessEdit,
  at: string,
) {
  const issues: GateIssue[] = [];
  const positive = (value: string, path: string) => {
    const number = parsePositiveWhole(value);
    if (number !== null) return number;
    issues.push({
      path,
      message: `${path.split(".").at(-1)} must be a positive whole number, or blank for the default.`,
    });
    return undefined;
  };
  if (Boolean(edit.endpoint) !== Boolean(dataset.endpoint))
    issues.push({
      path: `${at}.endpoint`,
      message: "Reload this dataset before changing its endpoint settings.",
    });
  const limits = Object.fromEntries(
    DATASET_LIMIT_KEYS.flatMap((key) => {
      const value = positive(edit.limits[key], `${at}.limits.${key}`);
      return value === undefined ? [] : [[key, value]];
    }),
  );
  const endpoint =
    edit.endpoint && dataset.endpoint
      ? {
          ...dataset.endpoint,
          access: {
            kind: "authenticated" as const,
            roles: edit.endpoint.roles,
            scopes: edit.endpoint.scopes,
          },
          tenant:
            edit.endpoint.tenantKind === "not-required"
              ? { kind: "not-required" as const }
              : {
                  kind: edit.endpoint.tenantKind,
                  mode: edit.endpoint.tenantMode,
                  ...(edit.endpoint.tenantColumn ? { column: edit.endpoint.tenantColumn } : {}),
                },
          maxLimit: positive(edit.endpoint.maxLimit, `${at}.endpoint.maxLimit`),
          cacheTtlMs: positive(edit.endpoint.cacheTtlMs, `${at}.endpoint.cacheTtlMs`),
        }
      : undefined;
  const candidate = {
    ...dataset,
    tenant: edit.tenantRequired
      ? { kind: "required" as const, field: edit.tenantField }
      : { kind: "not-required" as const },
    ...(Object.keys(limits).length || dataset.limits ? { limits } : {}),
    ...(endpoint ? { endpoint } : {}),
  };
  // Omit cleared optionals; Core owns all policy semantics and schema checks.
  if (endpoint) {
    if (endpoint.maxLimit === undefined) delete endpoint.maxLimit;
    if (endpoint.cacheTtlMs === undefined) delete endpoint.cacheTtlMs;
  }
  return { dataset: candidate, issues };
}
