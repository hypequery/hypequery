import { z } from "zod";

import {
  embedPermissionSetInputSchema,
  embedPermissionSetUpdateSchema,
  embedTenantInputSchema,
  embedTenantKeySchema,
  embedTenantPatchSchema,
} from "@/lib/embed-access/schemas";
import { tenantLimitsInputSchema } from "@/lib/embed-settings/tenant-limits-schema";
import { defineOperation } from "./define";
import { OperationError } from "./errors";
import { definedFields } from "./utils/fields";
import { record, removed, revoked, uuid as id } from "./utils/shapes";
import { validated } from "./utils/validate";

/**
 * Customer access (decision 0015) as registry operations: tenants,
 * permission sets, per-customer limits and customers' MCP sign-ins. Inputs are
 * plain objects; each handler validates through the page's own schema, so the
 * rules live in one place.
 */

const store = () => import("@/lib/embed-access/store");

async function conflict<T>(run: () => Promise<T>, code: "TENANT_EXISTS" | "PERMISSION_SET_EXISTS") {
  const { EmbedAccessConflictError } = await store();
  try {
    return await run();
  } catch (error) {
    if (error instanceof EmbedAccessConflictError) {
      throw new OperationError(code, "One with that id or name already exists.");
    }
    throw error;
  }
}

export const tenantsList = defineOperation({
  name: "tenants.list",
  summary: "List the project's customers (tenants) and whether each is enabled.",
  scope: "project",
  capability: "embed:view",
  destructive: false,
  http: { method: "GET", path: "/projects/{project}/customers/tenants" },
  input: z.object({ project: z.string() }),
  output: z.object({ tenants: z.array(record) }),
  errors: [],
  handler: async ({ project }) => ({
    tenants: await (await store()).listEmbedTenants(project.project.id),
  }),
});

export const tenantsCreate = defineOperation({
  name: "tenants.create",
  summary: "Register a customer by the id your app uses for it, with a display name.",
  scope: "project",
  capability: "embed:manage",
  destructive: false,
  http: { method: "POST", path: "/projects/{project}/customers/tenants" },
  input: z.object({
    project: z.string(),
    tenantKey: embedTenantKeySchema.describe("Your app's id for the customer."),
    displayName: z.string(),
    enabled: z.boolean().optional(),
  }),
  output: z.object({ tenant: record }),
  errors: ["TENANT_EXISTS"],
  handler: async ({ project }, input) => {
    const tenant = validated(embedTenantInputSchema, {
      tenantKey: input.tenantKey,
      displayName: input.displayName,
      ...definedFields(input, ["enabled"]),
    });
    const created = await conflict(
      async () => (await store()).createEmbedTenant(project.project.id, tenant),
      "TENANT_EXISTS",
    );
    return { tenant: created };
  },
});

export const tenantsUpdate = defineOperation({
  name: "tenants.update",
  summary: "Rename a customer, or disable it (which ends its users' MCP sign-ins).",
  scope: "project",
  capability: "embed:manage",
  destructive: false,
  http: { method: "PATCH", path: "/projects/{project}/customers/tenants/{tenant}" },
  input: z.object({
    project: z.string(),
    tenant: id.describe("The tenant's id from tenants.list."),
    displayName: z.string().optional(),
    enabled: z.boolean().optional(),
    confirm: z
      .boolean()
      .optional()
      .describe(
        "Required with enabled: false, after the user agrees: their sign-ins end for good.",
      ),
  }),
  output: z.object({ tenant: record }),
  errors: ["TENANT_NOT_FOUND", "CONFIRMATION_REQUIRED"],
  handler: async ({ project, actor }, input) => {
    // Disabling revokes every MCP grant for good, as tenants.remove does.
    if (input.enabled === false && input.confirm !== true) {
      throw new OperationError(
        "CONFIRMATION_REQUIRED",
        "Disabling a customer ends its users' MCP sign-ins, and re-enabling doesn't restore them.",
      );
    }
    const patch = validated(
      embedTenantPatchSchema,
      definedFields(input, ["displayName", "enabled"]),
    );
    const { updateTenant } = await import("@/lib/customer-access/tenant-service");
    const tenant = await updateTenant(project.project.id, input.tenant, patch, actor.userId);
    if (!tenant) throw new OperationError("TENANT_NOT_FOUND", "There is no such customer here.");
    return { tenant };
  },
});

export const tenantsRemove = defineOperation({
  name: "tenants.remove",
  summary: "Remove a customer and end its users' MCP sign-ins.",
  scope: "project",
  capability: "embed:manage",
  destructive: true,
  http: { method: "DELETE", path: "/projects/{project}/customers/tenants/{tenant}" },
  input: z.object({ project: z.string(), tenant: id }),
  output: removed,
  errors: ["TENANT_NOT_FOUND"],
  handler: async ({ project, actor }, input) => {
    const { removeTenant } = await import("@/lib/customer-access/tenant-service");
    if (!(await removeTenant(project.project.id, input.tenant, actor.userId))) {
      throw new OperationError("TENANT_NOT_FOUND", "There is no such customer here.");
    }
    return { removed: true as const };
  },
});

const permissionSetFields = {
  label: z.string(),
  datasets: z
    .union([z.literal("*"), record])
    .describe('"*" for every published dataset, or { dataset: { dimensions, measures } }.'),
  starterPrompts: z.array(z.string()).optional(),
  allowExport: z.boolean().optional(),
  showQuery: z.boolean().optional(),
  modelTier: z.enum(["standard", "premium"]).optional(),
  limits: z
    .object({ messagesPerUserPerDay: z.number(), messagesPerTenantPerDay: z.number() })
    .optional(),
};

const PERMISSION_FIELDS = [
  "label",
  "datasets",
  "starterPrompts",
  "allowExport",
  "showQuery",
  "modelTier",
  "limits",
] as const;

export const permissionSetsList = defineOperation({
  name: "permissionSets.list",
  summary: "List the permission sets that decide which datasets and fields customers' users see.",
  scope: "project",
  capability: "embed:view",
  destructive: false,
  http: { method: "GET", path: "/projects/{project}/customers/permission-sets" },
  input: z.object({ project: z.string() }),
  output: z.object({ permissionSets: z.array(record) }),
  errors: [],
  handler: async ({ project }) => ({
    permissionSets: await (await store()).listEmbedPermissionSets(project.project.id),
  }),
});

export const permissionSetsCreate = defineOperation({
  name: "permissionSets.create",
  summary: "Create a permission set: the datasets and fields a customer's users may query.",
  scope: "project",
  capability: "embed:manage",
  destructive: false,
  http: { method: "POST", path: "/projects/{project}/customers/permission-sets" },
  input: z.object({ project: z.string(), name: z.string(), ...permissionSetFields }),
  output: z.object({ permissionSet: record }),
  errors: ["PERMISSION_SET_EXISTS"],
  handler: async ({ project }, input) => {
    const permissionSet = validated(embedPermissionSetInputSchema, {
      name: input.name,
      ...definedFields(input, PERMISSION_FIELDS),
    });
    const created = await conflict(
      async () => (await store()).createEmbedPermissionSet(project.project.id, permissionSet),
      "PERMISSION_SET_EXISTS",
    );
    return { permissionSet: created };
  },
});

export const permissionSetsUpdate = defineOperation({
  name: "permissionSets.update",
  summary:
    "Change a permission set, guarded by the revision you read; fields you leave out keep their values.",
  scope: "project",
  capability: "embed:manage",
  destructive: false,
  http: { method: "PATCH", path: "/projects/{project}/customers/permission-sets/{permissionSet}" },
  input: z.object({
    project: z.string(),
    permissionSet: id,
    expectedRevision: z.number().int().min(1),
    ...permissionSetFields,
    label: permissionSetFields.label.optional(),
    datasets: permissionSetFields.datasets.optional(),
  }),
  output: z.object({ permissionSet: record }),
  errors: ["PERMISSION_SET_NOT_FOUND", "STALE_REVISION"],
  handler: async ({ project }, input) => {
    const { readEmbedPermissionSet, updateEmbedPermissionSet } = await store();
    const current = await readEmbedPermissionSet(project.project.id, input.permissionSet);
    if (!current)
      throw new OperationError("PERMISSION_SET_NOT_FOUND", "There is no such set here.");
    // The store replaces the whole set, defaulting what's missing; a PATCH keeps
    // the saved values instead, so a rename can't reset limits or the model tier.
    const update = validated(embedPermissionSetUpdateSchema, {
      ...definedFields(current, PERMISSION_FIELDS),
      ...definedFields(input, PERMISSION_FIELDS),
      expectedRevision: input.expectedRevision,
    });
    const result = await updateEmbedPermissionSet(project.project.id, input.permissionSet, update);
    if (result === "stale") {
      throw new OperationError("STALE_REVISION", "Someone else changed this permission set.");
    }
    if (!result) throw new OperationError("PERMISSION_SET_NOT_FOUND", "There is no such set here.");
    return { permissionSet: result };
  },
});

export const permissionSetsRemove = defineOperation({
  name: "permissionSets.remove",
  summary: "Delete a permission set; tokens naming it are refused from then on.",
  scope: "project",
  capability: "embed:manage",
  destructive: true,
  http: { method: "DELETE", path: "/projects/{project}/customers/permission-sets/{permissionSet}" },
  input: z.object({ project: z.string(), permissionSet: id }),
  output: removed,
  errors: ["PERMISSION_SET_NOT_FOUND"],
  handler: async ({ project }, input) => {
    const removed = await (
      await store()
    ).deleteEmbedPermissionSet(project.project.id, input.permissionSet);
    if (!removed)
      throw new OperationError("PERMISSION_SET_NOT_FOUND", "There is no such set here.");
    return { removed: true as const };
  },
});

async function limitsWithDefaults(projectId: string, organizationId: string) {
  const [
    { readTenantLimits },
    { organizationSharedGatewayLimits },
    { DEFAULT_TENANT_TOKENS_PER_MONTH },
  ] = await Promise.all([
    import("@/lib/embed-settings/tenant-limits"),
    import("@/lib/limits/shared-limiter"),
    import("@/lib/embed-chat/limits"),
  ]);
  const [limits, { tenant }] = await Promise.all([
    readTenantLimits(projectId),
    organizationSharedGatewayLimits(organizationId),
  ]);
  return {
    limits,
    defaults: {
      requestsPerMinute: tenant.requestsPerMinute,
      dailyExecutions: tenant.dailyExecutions,
      chatTokensPerMonth: DEFAULT_TENANT_TOKENS_PER_MONTH,
    },
  };
}

const limitsOutput = z.object({ limits: record, defaults: record });

export const customerLimitsGet = defineOperation({
  name: "customerLimits.get",
  summary: "Show each customer's query rate, daily query limit and chat token allowance.",
  scope: "project",
  capability: "embed:view",
  destructive: false,
  http: { method: "GET", path: "/projects/{project}/customers/limits" },
  input: z.object({ project: z.string() }),
  output: limitsOutput,
  errors: [],
  handler: async ({ project, actor }) =>
    await limitsWithDefaults(project.project.id, actor.organizationId),
});

export const customerLimitsSet = defineOperation({
  name: "customerLimits.set",
  summary:
    "Set each customer's query rate, daily query limit and chat tokens; null keeps the default.",
  scope: "project",
  capability: "embed:manage",
  destructive: false,
  http: { method: "PATCH", path: "/projects/{project}/customers/limits" },
  input: z.object({
    project: z.string(),
    requestsPerMinute: z.number().int().nullable(),
    dailyExecutions: z.number().int().nullable(),
    chatTokensPerMonth: z.number().int().nullable(),
  }),
  output: limitsOutput,
  errors: [],
  handler: async ({ project, actor }, input) => {
    const limits = validated(tenantLimitsInputSchema, {
      requestsPerMinute: input.requestsPerMinute,
      dailyExecutions: input.dailyExecutions,
      chatTokensPerMonth: input.chatTokensPerMonth,
    });
    const { saveTenantLimits } = await import("@/lib/embed-settings/tenant-limits");
    await saveTenantLimits(project.project.id, limits, actor.userId);
    return await limitsWithDefaults(project.project.id, actor.organizationId);
  },
});

const grants = () => import("@/lib/tenant-mcp/grant-store");

export const tenantGrantsList = defineOperation({
  name: "tenantGrants.list",
  summary: "List customers' users signed in to MCP, by customer and user.",
  scope: "project",
  // Lists end users' identifiers, so only those who may change access see it.
  capability: "embed:manage",
  destructive: false,
  http: { method: "GET", path: "/projects/{project}/customers/mcp-grants" },
  input: z.object({ project: z.string() }),
  output: z.object({ grants: z.array(record) }),
  errors: [],
  handler: async ({ project }) => ({
    grants: await (await grants()).listTenantMcpGrants(project.project.id),
  }),
});

export const tenantGrantsRevoke = defineOperation({
  name: "tenantGrants.revoke",
  summary: "End one customer user's MCP connection; it stops on its next call.",
  scope: "project",
  capability: "embed:manage",
  destructive: true,
  http: { method: "DELETE", path: "/projects/{project}/customers/mcp-grants/{grant}" },
  input: z.object({ project: z.string(), grant: id }),
  output: revoked,
  errors: ["GRANT_NOT_FOUND"],
  handler: async ({ project, actor }, input) => {
    const { userActor } = await import("@/lib/audit/events");
    const revoked = await (
      await grants()
    ).revokeTenantMcpGrant(project.project.id, input.grant, userActor(actor.userId));
    if (!revoked) throw new OperationError("GRANT_NOT_FOUND", "There is no such connection here.");
    return { revoked: true as const };
  },
});

export const tenantGrantsRevokeTenant = defineOperation({
  name: "tenantGrants.revokeTenant",
  summary: "End every MCP connection of one customer's users.",
  scope: "project",
  capability: "embed:manage",
  destructive: true,
  http: { method: "POST", path: "/projects/{project}/customers/mcp-grants/revoke-tenant" },
  input: z.object({ project: z.string(), tenantKey: embedTenantKeySchema }),
  output: z.object({ revoked: z.number().int() }),
  errors: [],
  handler: async ({ project, actor }, input) => {
    const { userActor } = await import("@/lib/audit/events");
    const revoked = await (
      await grants()
    ).revokeTenantMcpGrantsForTenant(project.project.id, input.tenantKey, userActor(actor.userId));
    return { revoked: Number(revoked) };
  },
});
