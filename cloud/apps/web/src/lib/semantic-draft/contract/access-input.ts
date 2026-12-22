import type { ProtocolDeploymentDatasetAnyVersion } from "@hypequery/protocol";

export const DATASET_LIMIT_KEYS = [
  "maxDimensions",
  "maxMeasures",
  "maxFilters",
  "maxResultSize",
] as const;

/** Keep incomplete numeric inputs as text until the shared server preview validates them. */
export type AccessEdit = {
  tenantRequired: boolean;
  tenantField: string;
  limits: Record<(typeof DATASET_LIMIT_KEYS)[number], string>;
  endpoint?: {
    roles: string[];
    scopes: string[];
    tenantKind: "required" | "optional" | "not-required";
    tenantMode: "auto-inject" | "manual";
    tenantColumn: string;
    maxLimit: string;
    cacheTtlMs: string;
  };
};

export function accessEditOf(dataset: ProtocolDeploymentDatasetAnyVersion): AccessEdit {
  const endpoint = dataset.endpoint;
  return {
    tenantRequired: dataset.tenant.kind === "required",
    tenantField: dataset.tenant.kind === "required" ? dataset.tenant.field : "",
    limits: {
      maxDimensions: dataset.limits?.maxDimensions?.toString() ?? "",
      maxMeasures: dataset.limits?.maxMeasures?.toString() ?? "",
      maxFilters: dataset.limits?.maxFilters?.toString() ?? "",
      maxResultSize: dataset.limits?.maxResultSize?.toString() ?? "",
    },
    ...(endpoint
      ? {
          endpoint: {
            roles: [...(endpoint.access.kind === "authenticated" ? endpoint.access.roles : [])],
            scopes: [...(endpoint.access.kind === "authenticated" ? endpoint.access.scopes : [])],
            tenantKind: endpoint.tenant.kind,
            tenantMode:
              endpoint.tenant.kind === "not-required" ? "auto-inject" : endpoint.tenant.mode,
            tenantColumn:
              endpoint.tenant.kind === "not-required" ? "" : (endpoint.tenant.column ?? ""),
            maxLimit: endpoint.maxLimit?.toString() ?? "",
            cacheTtlMs: endpoint.cacheTtlMs?.toString() ?? "",
          },
        }
      : {}),
  };
}

type TenantRequirement = NonNullable<AccessEdit["endpoint"]>["tenantKind"];

/**
 * Sets whether requests need a tenant. Requiring one keys the dataset on the
 * tenant column already chosen (here or on the endpoint); the endpoint takes
 * the same requirement and keeps its own column when it has one.
 */
export function withTenantRequirement(access: AccessEdit, next: TenantRequirement): AccessEdit {
  const { endpoint } = access;
  const required = next === "required";
  const column = access.tenantField || endpoint?.tenantColumn || "";
  return {
    ...access,
    tenantRequired: required,
    tenantField: required ? column : "",
    ...(endpoint
      ? {
          endpoint: {
            ...endpoint,
            tenantKind: next,
            tenantColumn: endpoint.tenantColumn || column,
          },
        }
      : {}),
  };
}

/** Changes the tenant key column; the endpoint follows unless it was set apart. */
export function withTenantField(access: AccessEdit, tenantField: string): AccessEdit {
  const { endpoint } = access;
  return {
    ...access,
    tenantField,
    ...(endpoint
      ? {
          endpoint: {
            ...endpoint,
            tenantColumn:
              !endpoint.tenantColumn || endpoint.tenantColumn === access.tenantField
                ? tenantField
                : endpoint.tenantColumn,
          },
        }
      : {}),
  };
}

/** A limit as typed: undefined when blank (the default), null unless a positive whole number. */
export function parsePositiveWhole(value: string): number | undefined | null {
  if (value === "") return undefined;
  const number = Number(value);
  return /^[0-9]+$/.test(value) && Number.isSafeInteger(number) && number > 0 ? number : null;
}
