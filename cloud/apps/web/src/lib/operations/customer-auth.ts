import { z } from "zod";

import { CUSTOMER_ACCESS_MODES, KEY_ACCESS_MODE_LIST } from "@/lib/customer-access/access-mode";
import { embedJwtIssuerFieldsSchema, embedJwtIssuerInputSchema } from "@/lib/embed-jwt/schemas";
import { MAX_ALLOWED_ORIGINS } from "@/lib/embed-settings/origins";
import { permissionListSchema } from "@/lib/gateway-credentials/permission-schema";
import { signingKeyCreateInputSchema } from "@/lib/signing-keys/schemas";
import { publicSigningJwk, signingKeyTokenShape } from "@/lib/signing-keys/verify";
import { embedOidcClientInputSchema } from "@/lib/tenant-mcp/oidc-client-schemas";
import { defineOperation } from "./define";
import { OperationError } from "./errors";
import { record, removed, revoked, uuid } from "./utils/shapes";
import { validated } from "./utils/validate";
import { asAuditedActor } from "./utils/audit-actor";

/**
 * How a customer's app identifies its users as operations: the
 * access mode, allowed origins, the JWT issuer, OIDC sign-in for MCP, managed
 * signing keys for in-app agents, and the proof that scoping works. Changes need `credentials:manage`, because each
 * decides who reaches data or issues credentials. Only Admins hold it.
 */

function stale(): never {
  throw new OperationError(
    "STALE_REVISION",
    "Someone else changed these settings since you read them.",
  );
}

export const customerAccessGet = defineOperation({
  name: "customerAccess.get",
  summary:
    "Show how the app identifies its customers' users, the customer origin, and a dataset to prove scoping with.",
  scope: "project",
  capability: "embed:view",
  destructive: false,
  http: { method: "GET", path: "/projects/{project}/customers/access" },
  input: z.object({ project: z.string() }),
  output: z.object({
    access: record,
    release: z.string().nullable(),
    customerOrigin: z.string(),
    dataset: record.nullable(),
  }),
  errors: [],
  handler: async ({ project, actor }) => {
    const [
      { readCustomerAccess },
      { readMemberContract },
      { provingQuery },
      { customerEndpointOrigin },
    ] = await Promise.all([
      import("@/lib/customer-access/store"),
      import("@/lib/control-plane/member-contract"),
      import("@/lib/customer-access/prove-query"),
      import("@/lib/endpoints/customer-host"),
    ]);
    const [access, active] = await Promise.all([
      readCustomerAccess(project.project.id),
      readMemberContract({ projectId: project.project.id, userId: actor.userId }, project.target),
    ]);
    const proving = active ? provingQuery(active.deployment, "*") : null;
    return {
      access: { mode: access.mode, completedAt: access.completedAt, credential: access.credential },
      release: active?.releaseIdentity ?? null,
      customerOrigin: customerEndpointOrigin(project.project.endpointSlug),
      dataset: proving?.ok
        ? { name: proving.query.dataset, path: proving.query.path, body: proving.query.body }
        : null,
    };
  },
});

export const customerAccessSetMode = defineOperation({
  name: "customerAccess.setMode",
  summary:
    "Choose how the app identifies its customers' users: jwt (your provider), minted (your backend mints tokens), backend (your backend names the customer) or internal.",
  scope: "project",
  capability: "credentials:manage",
  destructive: false,
  http: { method: "PATCH", path: "/projects/{project}/customers/access" },
  input: z.object({ project: z.string(), mode: z.enum(CUSTOMER_ACCESS_MODES) }),
  output: z.object({ access: record }),
  errors: [],
  handler: async ({ project, actor }, input) => {
    const { setCustomerAccessMode } = await import("@/lib/customer-access/set-access-mode");
    const result = await asAuditedActor(actor, () =>
      setCustomerAccessMode({
        projectId: project.project.id,
        userId: actor.userId,
        mode: input.mode,
      }),
    );
    return { access: result.access };
  },
});

export const customerAccessCreateKey = defineOperation({
  name: "customerAccess.createKey",
  summary:
    "Create the server key a minted or backend mode uses, for any customer. Its token is returned once.",
  scope: "project",
  capability: "credentials:manage",
  destructive: false,
  // A key's token is a long-lived credential: never handed to a model (0019 §3).
  surfaces: { connector: false },
  http: { method: "POST", path: "/projects/{project}/customers/access/key" },
  input: z.object({
    project: z.string(),
    mode: z.enum(KEY_ACCESS_MODE_LIST),
    roles: permissionListSchema.default([]),
    scopes: permissionListSchema.default([]),
  }),
  output: z.object({ access: record, token: z.string() }),
  errors: [],
  handler: async ({ project, actor }, input) => {
    const { setCustomerAccessMode } = await import("@/lib/customer-access/set-access-mode");
    const result = await asAuditedActor(actor, () =>
      setCustomerAccessMode({
        projectId: project.project.id,
        userId: actor.userId,
        mode: input.mode,
        key: { roles: input.roles, scopes: input.scopes },
      }),
    );
    if (!result.token) throw new OperationError("INTERNAL", "The key was not created.");
    return { access: result.access, token: result.token };
  },
});

export const customerAccessProve = defineOperation({
  name: "customerAccess.prove",
  summary:
    "Prove customer scoping: one query as a chosen customer through the customer origin, then the same query with no customer, which must be refused.",
  scope: "project",
  capability: "credentials:manage",
  destructive: false,
  // The no-customer step runs as the acting member on the data path, whether
  // they came with a session, a management token or a connector grant.
  //The test token for the chosen customer never leaves the server.
  http: { method: "POST", path: "/projects/{project}/customers/access/prove" },
  input: z.object({
    project: z.string(),
    tenantId: z.string().trim().max(128).nullable().default(null),
    origin: z.string().url().max(300).nullable().default(null),
    permissionSetId: uuid.nullable().default(null),
    sampleToken: z
      .string()
      .trim()
      .max(8_192)
      .nullable()
      .default(null)
      .describe("A JWT from your app; checked and never echoed back."),
  }),
  output: z.object({ result: record }),
  errors: [],
  handler: async ({ project, actor, origin }, input) => {
    const [{ proveCustomerAccess }, { proveDependencies }, { customerEndpointOrigin }] =
      await Promise.all([
        import("@/lib/customer-access/prove"),
        import("@/lib/customer-gateway/prove-dependencies"),
        import("@/lib/endpoints/customer-host"),
      ]);
    const result = await proveCustomerAccess(
      {
        tenantId: input.tenantId || null,
        origin: input.origin === null ? null : new URL(input.origin).origin,
        permissionSetId: input.permissionSetId,
        sampleToken: input.sampleToken || null,
      },
      {
        member: { userId: actor.userId },
        cloudOrigin: origin,
        projectId: project.project.id,
        endpointSlug: project.project.endpointSlug,
        customerOrigin: customerEndpointOrigin(project.project.endpointSlug),
        target: project.target,
      },
      proveDependencies(),
    );
    return { result };
  },
});

export const customerSettingsGet = defineOperation({
  name: "customerSettings.get",
  summary: "Show the allowed browser origins and how customers register.",
  scope: "project",
  capability: "embed:view",
  destructive: false,
  http: { method: "GET", path: "/projects/{project}/customers/settings" },
  input: z.object({ project: z.string() }),
  output: z.object({ settings: record }),
  errors: [],
  handler: async ({ project }) => {
    const { readEmbedSettings } = await import("@/lib/embed-settings/store");
    return { settings: await readEmbedSettings(project.project.id) };
  },
});

export const customerSettingsSet = defineOperation({
  name: "customerSettings.set",
  summary:
    "Replace the browser origins allowed to call customer endpoints, and choose whether customers register on first use.",
  scope: "project",
  capability: "credentials:manage",
  destructive: false,
  http: { method: "PATCH", path: "/projects/{project}/customers/settings" },
  input: z.object({
    project: z.string(),
    allowedOrigins: z.array(z.string().max(300)).max(MAX_ALLOWED_ORIGINS),
    expectedRevision: z
      .number()
      .int()
      .min(0)
      .describe("From customerSettings.get; 0 before any save."),
    tenantRegistration: z.enum(["automatic", "listed"]).optional(),
  }),
  output: z.object({ settings: record }),
  errors: ["STALE_REVISION"],
  handler: async ({ project }, input) => {
    const { setAllowedOrigins } = await import("@/lib/customer-access/allowed-origins");
    const saved = await setAllowedOrigins({
      projectId: project.project.id,
      allowedOrigins: input.allowedOrigins,
      expectedRevision: input.expectedRevision,
      ...(input.tenantRegistration ? { tenantRegistration: input.tenantRegistration } : {}),
    });
    if (saved.status === "invalid") {
      throw new OperationError(
        "INVALID_INPUT",
        "Each origin is a scheme and host, such as https://app.example.com or https://*.example.com.",
        saved.invalid.map((origin) => ({ path: "allowedOrigins", message: origin })),
      );
    }
    if (saved.status === "stale") stale();
    // The service types its rows as unknown; `record` takes any object.
    return { settings: saved.settings as Record<string, unknown> };
  },
});

export const jwtIssuerGet = defineOperation({
  name: "jwtIssuer.get",
  summary: "Show the identity provider whose JWTs your app's users present, with its health.",
  scope: "project",
  capability: "embed:view",
  destructive: false,
  http: { method: "GET", path: "/projects/{project}/customers/jwt-issuer" },
  input: z.object({ project: z.string() }),
  output: z.object({
    issuer: record.nullable(),
    health: record.nullable(),
    access: record.nullable(),
  }),
  errors: [],
  handler: async ({ project }) => {
    const { readEmbedJwtIssuer, readEmbedJwtIssuerAccess, readEmbedJwtIssuerHealth } =
      await import("@/lib/embed-jwt/store");
    const issuer = await readEmbedJwtIssuer(project.project.id);
    const [health, access] = issuer
      ? await Promise.all([
          readEmbedJwtIssuerHealth(project.project.id, issuer),
          readEmbedJwtIssuerAccess(project.project.id, issuer),
        ])
      : [null, null];
    return { issuer, health, access };
  },
});

export const jwtIssuerSave = defineOperation({
  name: "jwtIssuer.save",
  summary:
    "Trust your identity provider's JWTs: issuer, audience, JWKS URL and which claims name the customer and access.",
  scope: "project",
  capability: "credentials:manage",
  destructive: false,
  // Trusting an issuer lets whoever holds its keys sign in as any tenant, so
  // it stays off the connector, where injected text could choose the JWKS URL
  // (connector/trust-anchors.test.ts). Removing an issuer stays on it.
  surfaces: { connector: false },
  http: { method: "PUT", path: "/projects/{project}/customers/jwt-issuer" },
  // The fields themselves, so the spec and the connector show what to send.
  input: embedJwtIssuerFieldsSchema.extend({ project: z.string() }),
  output: z.object({ issuer: record }),
  errors: ["STALE_REVISION", "ISSUER_UNREADABLE", "ALREADY_CONFIGURED", "NOT_CONFIGURED"],
  handler: async ({ project, actor }, input) => {
    const { project: _slug, ...fields } = input;
    void _slug;
    const issuer = validated(embedJwtIssuerInputSchema, fields);
    const [{ saveJwtIssuer }, { EmbedJwtIssuerReferenceError }] = await Promise.all([
      import("@/lib/customer-access/jwt-issuer"),
      import("@/lib/embed-jwt/store"),
    ]);
    try {
      const saved = await asAuditedActor(actor, () =>
        saveJwtIssuer(project.project.id, issuer, actor.userId),
      );
      switch (saved.status) {
        case "saved":
          return { issuer: saved.issuer as Record<string, unknown> };
        case "jwks-unreadable":
          throw new OperationError(
            "ISSUER_UNREADABLE",
            "The JWKS URL didn't return a public key set.",
          );
        case "exists":
          throw new OperationError(
            "ALREADY_CONFIGURED",
            "An identity provider is already configured.",
          );
        case "stale":
          return stale();
        case "not-configured":
          throw new OperationError("NOT_CONFIGURED", "No identity provider is configured.");
      }
    } catch (error) {
      if (error instanceof EmbedJwtIssuerReferenceError) {
        throw new OperationError(
          "INVALID_INPUT",
          error.message === "credential"
            ? "Choose an active server API key from this project."
            : "Choose a permission set from this project.",
        );
      }
      throw error;
    }
  },
});

export const jwtIssuerRemove = defineOperation({
  name: "jwtIssuer.remove",
  summary: "Stop trusting the identity provider's JWTs; tokens from it are refused from then on.",
  scope: "project",
  capability: "credentials:manage",
  destructive: true,
  http: { method: "DELETE", path: "/projects/{project}/customers/jwt-issuer" },
  input: z.object({ project: z.string() }),
  output: removed,
  errors: ["NOT_CONFIGURED"],
  handler: async ({ project, actor }) => {
    const { deleteEmbedJwtIssuer } = await import("@/lib/embed-jwt/store");
    const removed = await asAuditedActor(actor, () =>
      deleteEmbedJwtIssuer(project.project.id, actor.userId),
    );
    if (!removed) {
      throw new OperationError("NOT_CONFIGURED", "No identity provider is configured.");
    }
    return { removed: true as const };
  },
});

export const oidcClientGet = defineOperation({
  name: "oidcClient.get",
  summary:
    "Show OIDC sign-in for customers' MCP users, with the redirect and MCP URLs to register (never the client secret).",
  scope: "project",
  capability: "embed:view",
  destructive: false,
  http: { method: "GET", path: "/projects/{project}/customers/oidc-client" },
  input: z.object({ project: z.string() }),
  output: z.object({
    client: record.nullable(),
    redirectUri: z.string().optional(),
    mcpUrl: z.string().optional(),
  }),
  errors: [],
  handler: async ({ project }) => {
    const [{ readEmbedOidcClient }, { oidcAddresses }] = await Promise.all([
      import("@/lib/tenant-mcp/oidc-client-store"),
      import("@/lib/customer-access/oidc-client"),
    ]);
    const [client, urls] = await Promise.all([
      readEmbedOidcClient(project.project.id),
      oidcAddresses(project.project.id),
    ]);
    return { client, ...urls };
  },
});

export const oidcClientSave = defineOperation({
  name: "oidcClient.save",
  summary:
    "Let customers' users sign in to MCP with your identity provider: issuer, client id and (the first time) secret.",
  scope: "project",
  capability: "credentials:manage",
  destructive: false,
  // It takes the provider's client secret, which never passes through a model.
  surfaces: { connector: false },
  http: { method: "PUT", path: "/projects/{project}/customers/oidc-client" },
  input: embedOidcClientInputSchema.extend({
    project: z.string(),
    confirm: z
      .boolean()
      .optional()
      .describe("Required to change the issuer, after the user agrees: customers' sign-ins end."),
  }),
  output: z.object({
    client: record,
    redirectUri: z.string().optional(),
    mcpUrl: z.string().optional(),
  }),
  errors: [
    "STALE_REVISION",
    "ISSUER_UNREADABLE",
    "ALREADY_CONFIGURED",
    "NOT_CONFIGURED",
    "ISSUER_REQUIRED",
    "CONFIRMATION_REQUIRED",
  ],
  handler: async ({ project, actor }, input) => {
    const { project: _slug, confirm, ...fields } = input;
    void _slug;
    const client = validated(embedOidcClientInputSchema, fields);
    const [{ saveOidcClient, oidcAddresses }, { EmbedOidcPrerequisiteError, readEmbedOidcClient }] =
      await Promise.all([
        import("@/lib/customer-access/oidc-client"),
        import("@/lib/tenant-mcp/oidc-client-store"),
      ]);
    // A new issuer ends every customer MCP sign-in, as oidcClient.remove does.
    const current = await readEmbedOidcClient(project.project.id);
    if (current && current.issuer !== client.issuer && confirm !== true) {
      throw new OperationError(
        "CONFIRMATION_REQUIRED",
        "Changing the issuer ends every customer's MCP sign-in; their users sign in again.",
      );
    }
    try {
      const saved = await saveOidcClient(project.project.id, client, actor.userId);
      switch (saved.status) {
        case "saved":
          return {
            client: saved.client as Record<string, unknown>,
            ...(await oidcAddresses(project.project.id)),
          };
        case "discovery-unreadable":
          throw new OperationError(
            "ISSUER_UNREADABLE",
            "The issuer's /.well-known/openid-configuration couldn't be read.",
          );
        case "discovery-invalid":
          throw new OperationError("ISSUER_UNREADABLE", saved.message);
        case "exists":
          throw new OperationError("ALREADY_CONFIGURED", "Sign-in is already configured.");
        case "stale":
          return stale();
        case "secret-required":
          throw new OperationError("INVALID_INPUT", "Enter the client secret.", [
            { path: "clientSecret", message: "Required the first time." },
          ]);
        case "not-configured":
          throw new OperationError("NOT_CONFIGURED", "Sign-in isn't configured.");
      }
    } catch (error) {
      if (error instanceof EmbedOidcPrerequisiteError) {
        throw new OperationError(
          "ISSUER_REQUIRED",
          "Set up your identity provider's JWTs first: sign-in reads the customer with the same claims.",
        );
      }
      throw error;
    }
  },
});

export const oidcClientRemove = defineOperation({
  name: "oidcClient.remove",
  summary: "Remove OIDC sign-in; every customer MCP connection ends with it.",
  scope: "project",
  capability: "credentials:manage",
  destructive: true,
  http: { method: "DELETE", path: "/projects/{project}/customers/oidc-client" },
  input: z.object({ project: z.string() }),
  output: removed,
  errors: ["NOT_CONFIGURED"],
  handler: async ({ project, actor }) => {
    const { deleteEmbedOidcClient } = await import("@/lib/tenant-mcp/oidc-client-store");
    if (!(await deleteEmbedOidcClient(project.project.id, actor.userId))) {
      throw new OperationError("NOT_CONFIGURED", "Sign-in isn't configured.");
    }
    return { removed: true as const };
  },
});

const signingKey = z.object({
  id: z.string(),
  kid: z.string(),
  label: z.string(),
  /** The public key as a JWK, for the customer's own services to verify with. */
  publicJwk: record,
  createdAt: z.string(),
  revokedAt: z.string().nullable(),
  active: z.boolean(),
});

function signingKeyView(key: {
  id: string;
  kid: string;
  label: string;
  publicKey: string;
  createdAt: Date;
  revokedAt: Date | null;
}) {
  return {
    id: key.id,
    kid: key.kid,
    label: key.label,
    publicJwk: publicSigningJwk(key),
    createdAt: key.createdAt.toISOString(),
    revokedAt: key.revokedAt?.toISOString() ?? null,
    active: key.revokedAt === null,
  };
}

export const signingKeysList = defineOperation({
  name: "signingKeys.list",
  summary:
    "List the project's managed signing keys for in-app agent tokens (public keys only), with the audience and claims tokens carry.",
  scope: "project",
  capability: "embed:view",
  destructive: false,
  http: { method: "GET", path: "/projects/{project}/customers/signing-keys" },
  input: z.object({ project: z.string() }),
  output: z.object({
    keys: z.array(signingKey),
    audience: z.string(),
    claims: record,
    maxLifetimeSeconds: z.number(),
  }),
  errors: [],
  handler: async ({ project }) => {
    const { listSigningKeys } = await import("@/lib/signing-keys/store");
    const keys = await listSigningKeys(project.project.id);
    return {
      keys: keys.map(signingKeyView),
      ...signingKeyTokenShape(project.project.protocolName),
    };
  },
});

export const signingKeysCreate = defineOperation({
  name: "signingKeys.create",
  summary:
    "Create a signing key your backend mints in-app agent tokens with. Its private key is returned once and never stored.",
  scope: "project",
  capability: "credentials:manage",
  destructive: false,
  // It returns a private key, which is never handed to a model (0019 §3).
  surfaces: { connector: false },
  http: { method: "POST", path: "/projects/{project}/customers/signing-keys" },
  input: signingKeyCreateInputSchema.extend({ project: z.string() }),
  output: z.object({
    key: signingKey,
    privateKey: z
      .string()
      .describe(
        "A private JWK (JSON) with hq_project (the project's protocol name; the audience is hypequery-agent:<hq_project>) and hq_endpoint (the customer origin whose /mcp serves tenant MCP). Store it in your server's secrets.",
      ),
    audience: z.string(),
    claims: record,
    maxLifetimeSeconds: z.number(),
  }),
  errors: ["SIGNING_KEY_LIMIT"],
  handler: async ({ project, actor }, input) => {
    const { createSigningKey, MAX_ACTIVE_SIGNING_KEYS } = await import("@/lib/signing-keys/store");
    const created = await createSigningKey({
      projectId: project.project.id,
      label: input.label,
      roles: input.roles,
      scopes: input.scopes,
      actorUserId: actor.userId,
    });
    if (created === "limit") {
      throw new OperationError(
        "SIGNING_KEY_LIMIT",
        `A project can have ${MAX_ACTIVE_SIGNING_KEYS} active signing keys.`,
      );
    }
    return {
      key: signingKeyView(created.key),
      privateKey: JSON.stringify(created.privateJwk),
      ...signingKeyTokenShape(project.project.protocolName),
    };
  },
});

export const signingKeysRevoke = defineOperation({
  name: "signingKeys.revoke",
  summary:
    "Revoke a signing key; every token it signed is refused from the next request, even before it expires.",
  scope: "project",
  capability: "credentials:manage",
  destructive: true,
  http: { method: "DELETE", path: "/projects/{project}/customers/signing-keys/{key}" },
  input: z.object({ project: z.string(), key: uuid }),
  output: revoked,
  errors: ["SIGNING_KEY_NOT_FOUND"],
  handler: async ({ project, actor }, input) => {
    const { revokeSigningKey } = await import("@/lib/signing-keys/store");
    if (!(await revokeSigningKey(project.project.id, input.key, actor.userId))) {
      throw new OperationError("SIGNING_KEY_NOT_FOUND", "No active signing key with that id here.");
    }
    return { revoked: true as const };
  },
});
