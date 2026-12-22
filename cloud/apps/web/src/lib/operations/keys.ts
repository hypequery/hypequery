import { TENANT_ID } from "@/lib/id-patterns";
import { z } from "zod";

import { permissionListSchema } from "@/lib/gateway-credentials/permission-schema";
import { defineOperation } from "./define";
import { OperationError } from "./errors";
import { record, revoked, uuid as id } from "./utils/shapes";

/**
 * Deploy keys (CI) and API keys (runtime) as operations, Admins only. Creating
 * a key returns its token once and is never offered on the connector
 * (decision 0019 §3); listing and revoking are.
 */

export const deployKeysList = defineOperation({
  name: "deployKeys.list",
  summary: "List the project's deploy keys (for CI), with when each was last used.",
  scope: "project",
  capability: "credentials:manage",
  destructive: false,
  http: { method: "GET", path: "/projects/{project}/deploy-keys" },
  input: z.object({ project: z.string() }),
  output: z.object({ keys: z.array(record) }),
  errors: [],
  handler: async ({ project }) => {
    const { listDeploymentCredentials } = await import("@/lib/deployment-credentials/store");
    return { keys: await listDeploymentCredentials(project.project.id) };
  },
});

export const deployKeysCreate = defineOperation({
  name: "deployKeys.create",
  summary: "Create a deploy key for CI; its token is returned once.",
  scope: "project",
  capability: "credentials:manage",
  destructive: false,
  surfaces: { connector: false },
  http: { method: "POST", path: "/projects/{project}/deploy-keys" },
  input: z.object({ project: z.string(), label: z.string().trim().min(1).max(80) }),
  output: z.object({ key: record }),
  errors: [],
  handler: async ({ project, actor }, input) => {
    const { createDeploymentCredential } = await import("@/lib/deployment-credentials/store");
    const key = await createDeploymentCredential({
      projectId: project.project.id,
      createdByUserId: actor.userId,
      label: input.label,
    });
    return { key };
  },
});

export const deployKeysRevoke = defineOperation({
  name: "deployKeys.revoke",
  summary: "Revoke a deploy key; CI using it stops deploying.",
  scope: "project",
  capability: "credentials:manage",
  destructive: true,
  http: { method: "DELETE", path: "/projects/{project}/deploy-keys/{key}" },
  input: z.object({ project: z.string(), key: id }),
  output: revoked,
  errors: ["KEY_NOT_FOUND"],
  handler: async ({ project, actor }, input) => {
    const [{ revokeDeploymentCredential }, { userActor }] = await Promise.all([
      import("@/lib/deployment-credentials/store"),
      import("@/lib/audit/events"),
    ]);
    const revoked = await revokeDeploymentCredential(project.project.id, input.key, {
      actor: userActor(actor.userId),
    });
    if (!revoked) throw new OperationError("KEY_NOT_FOUND", "No active key with that id here.");
    return { revoked: true as const };
  },
});

const tenantAuthority = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("trusted-server") }),
  z.object({
    kind: z.literal("bound"),
    tenants: z.array(z.string().regex(TENANT_ID)).min(1).max(32),
  }),
]);

export const apiKeysList = defineOperation({
  name: "apiKeys.list",
  summary:
    "List the project's API keys and approved MCP connections, with their roles, scopes and customers.",
  scope: "project",
  capability: "credentials:manage",
  destructive: false,
  http: { method: "GET", path: "/projects/{project}/api-keys" },
  input: z.object({ project: z.string() }),
  output: z.object({ keys: z.array(record), mcpConnections: z.array(record) }),
  errors: [],
  handler: async ({ project }) => {
    const [{ listGatewayCredentials }, { listMcpOAuthGrants }] = await Promise.all([
      import("@/lib/gateway-credentials/store"),
      import("@/lib/mcp-oauth/provider-grants"),
    ]);
    const [keys, mcpConnections] = await Promise.all([
      listGatewayCredentials(project.project.id),
      listMcpOAuthGrants(project.project.id),
    ]);
    return { keys, mcpConnections };
  },
});

export const apiKeysCreate = defineOperation({
  name: "apiKeys.create",
  summary:
    "Create an API key with roles, scopes and which customers it may act for; its token is returned once.",
  scope: "project",
  capability: "credentials:manage",
  destructive: false,
  surfaces: { connector: false },
  http: { method: "POST", path: "/projects/{project}/api-keys" },
  input: z.object({
    project: z.string(),
    label: z.string().trim().min(1).max(80),
    roles: permissionListSchema.default([]),
    scopes: permissionListSchema.default([]),
    tenantAuthority: tenantAuthority.describe(
      "trusted-server: your backend names the customer per request; bound: only these customers.",
    ),
    expiresInDays: z.number().int().min(1).max(90).optional(),
  }),
  output: z.object({ key: record }),
  errors: [],
  handler: async ({ project, actor }, input) => {
    const { createGatewayCredential } = await import("@/lib/gateway-credentials/store");
    const key = await createGatewayCredential({
      projectId: project.project.id,
      createdByUserId: actor.userId,
      label: input.label,
      roles: input.roles,
      scopes: input.scopes,
      tenantAuthority: input.tenantAuthority,
      ...(input.expiresInDays
        ? { expiresAt: new Date(Date.now() + input.expiresInDays * 24 * 60 * 60 * 1000) }
        : {}),
    });
    return { key };
  },
});

export const apiKeysRevoke = defineOperation({
  name: "apiKeys.revoke",
  summary: "Revoke an API key or an approved MCP connection; it stops on its next call.",
  scope: "project",
  capability: "credentials:manage",
  destructive: true,
  http: { method: "DELETE", path: "/projects/{project}/api-keys/{key}" },
  input: z.object({ project: z.string(), key: id }),
  output: revoked,
  errors: ["KEY_NOT_FOUND"],
  handler: async ({ project, actor }, input) => {
    const [{ revokeGatewayCredential }, { revokeMcpOAuthGrant }, { userActor }] = await Promise.all(
      [
        import("@/lib/gateway-credentials/store"),
        import("@/lib/mcp-oauth/provider-grants"),
        import("@/lib/audit/events"),
      ],
    );
    const by = userActor(actor.userId);
    const revoked =
      (await revokeGatewayCredential(project.project.id, input.key, { actor: by })) ||
      (await revokeMcpOAuthGrant(project.project.id, input.key, by));
    if (!revoked) throw new OperationError("KEY_NOT_FOUND", "No active key with that id here.");
    return { revoked: true as const };
  },
});
