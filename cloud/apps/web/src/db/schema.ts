import type { OnboardingEntry } from "@/lib/semantic-draft/ledger/entry";
import type {
  ProtocolDeploymentBundleManifest,
  ProtocolDeploymentContractAnyVersion,
  ProtocolDeploymentReleaseEnvelope,
} from "@hypequery/protocol";
import type { OnboardingPreference } from "@/lib/onboarding/preference";
import type { SharedDatasetChoices } from "@/lib/customer-access/shared-dataset-choices";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import type { CodeDraftCheckReport } from "@/lib/deployments/code-draft-check-report";
import type { OnboardingResolution } from "@/lib/semantic-draft/issues/resolution";
import type { SetupAnswers } from "@/lib/semantic-draft/setup/setup-answers";
import type { BusinessProfile } from "@/lib/semantic-draft/draft/business-profile";
import type { RequestLogOutcomeCategory } from "@/lib/request-logs/outcome";
import type { RequestLogFailureDetail, RequestLogOrigin } from "@/lib/request-logs/failure-detail";
import type { RequestLogOperation } from "@/lib/request-logs/model";
import type {
  AssistantLogOutcome,
  AssistantLogSurface,
  AssistantToolCall,
} from "@/lib/request-logs/assistant-model";
import type { AuditAction, AuditActorType, AuditMetadata } from "@/lib/audit/events";
import type { AnalysisDocument } from "@/lib/analyses/document";
import type { EmbedConstraint } from "@/lib/embed-tokens/constraint-schema";
import type { EncryptedSecretPayload } from "@/lib/secrets/cipher";
import type { CustomerAccessMode } from "@/lib/customer-access/access-mode";
import type { CustomColors } from "@/lib/dashboards/theme";
import type { DatasetIdentity } from "@/lib/dataset-access/rules";
import type { BetaMessageParam } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type {
  EmbedLimits,
  EmbedModelTier,
  EmbedStoredPermissionDatasets,
} from "@/lib/embed-access/types";
import {
  pgTable,
  text,
  timestamp,
  pgEnum,
  boolean,
  uniqueIndex,
  index,
  integer,
  bigint,
  date,
  jsonb,
  primaryKey,
  unique,
  check,
} from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";

// Better Auth owns the identity + control-plane multi-tenancy tables
// (user, session, account, verification, organization, member, invitation).
// Re-export them so `db` (and the drizzle adapter) see one unified schema.
export * from "./auth-schema";
export * from "./mcp-oauth-schema";
export * from "./management-token-schema";
export * from "./agent-feedback-schema";
export * from "./chat-record-schema";
export * from "./feedback-schema";
export * from "./activation-schema";
export * from "./instance-schema";
import { createdAt, projectRef, tz, updatedAt, userRef, uuidPk } from "./columns";
import { member as authMember, organization as authOrganization, user } from "./auth-schema";

/**
 * Control-plane schema for the hypequery PRODUCT (not identity).
 * Identity/membership live in @/db/auth-schema; here live only the things that
 * belong to a deployed dataset endpoint.
 */

/** Organization-owned namespace used by protocol release targets. */
export const projects = pgTable(
  "project",
  {
    id: uuidPk(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => authOrganization.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),
    // Globally unique protocol target token (for example "acme:analytics").
    protocolName: text("protocol_name").notNull().unique(),
    managedBy: text("managed_by").$type<"code" | "chat">(),
    onboardingPreference: jsonb("onboarding_preference").$type<OnboardingPreference>(),
    /** Datasets a member confirmed are shared by every customer, by dataset name. */
    sharedDatasets: jsonb("shared_datasets").$type<SharedDatasetChoices>(),
    // One immutable DNS label identifies this project on hypequery.app.
    endpointSlug: text("endpoint_slug")
      .notNull()
      .default(sql`('project-' || replace(gen_random_uuid()::text, '-', ''))`),
    currentRevision: text("current_revision"),
    publishedVersionCounter: integer("published_version_counter").notNull().default(0),
    /**
     * How long dashboard tiles keep their results, in seconds, for every dataset
     * (Settings › Dashboards). Null is the 60 s default; 0 runs every tile fresh.
     */
    dashboardCacheSeconds: integer("dashboard_cache_seconds"),
    name: text("name").notNull(),
    createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("project_organization_slug_uidx").on(table.organizationId, table.slug),
    uniqueIndex("project_protocol_name_uidx").on(table.protocolName),
    index("project_organization_id_idx").on(table.organizationId),
    uniqueIndex("project_endpoint_slug_uidx").on(table.endpointSlug),
    check("project_published_version_counter_check", sql`${table.publishedVersionCounter} >= 0`),
    check("project_managed_by_check", sql`${table.managedBy} IN ('chat', 'code')`),
    check(
      "project_dashboard_cache_seconds_check",
      sql`${table.dashboardCacheSeconds} IS NULL OR (${table.dashboardCacheSeconds} >= 0 AND ${table.dashboardCacheSeconds} <= 86400)`,
    ),
  ],
);

/**
 * Which project a pre-track-X environment became (migration 0072). Secrets
 * written before the project split are bound to that environment's ID; readers accept
 * such a context only for the project it maps to. One row per environment,
 * at most one per project. Nothing else may use it.
 */
export const legacyEnvironmentBindings = pgTable(
  "legacy_environment_binding",
  {
    environmentId: text("environment_id").primaryKey(),
    projectId: projectRef(() => projects.id),
  },
  (table) => [uniqueIndex("legacy_environment_binding_project_uidx").on(table.projectId)],
);

/**
 * Project-scoped credentials used by non-interactive deployment
 * clients. Only a domain-separated token digest is stored; the bearer token is
 * returned once when the credential is created.
 */
export const deploymentCredentials = pgTable(
  "deployment_credential",
  {
    id: uuidPk(),
    projectId: projectRef(() => projects.id),
    createdByUserId: userRef("created_by_user_id"),
    label: text("label").notNull(),
    kind: text("kind").notNull().default("manual"),
    scope: text("scope").notNull().default("deploy:submit"),
    hashedToken: text("hashed_token").notNull().unique(),
    tokenPrefix: text("token_prefix").notNull(),
    expiresAt: tz("expires_at").notNull(),
    lastUsedAt: tz("last_used_at"),
    revokedAt: tz("revoked_at"),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("deployment_credential_hashed_token_uidx").on(table.hashedToken),
    index("deployment_credential_project_id_idx").on(table.projectId),
  ],
);

/**
 * Single-use PKCE authorization codes issued to the local CLI after a user
 * approves access in their browser. Only a domain-separated digest is stored.
 */
export const cliAuthorizationCodes = pgTable(
  "cli_authorization_code",
  {
    id: uuidPk(),
    projectId: projectRef(() => projects.id),
    userId: userRef("user_id", "cascade"),
    hashedCode: text("hashed_code").notNull().unique(),
    codeChallenge: text("code_challenge").notNull(),
    redirectUri: text("redirect_uri").notNull(),
    /**
     * The member approved a page that named management access, because
     * the CLI asked for it when it opened the page. The token exchange issues
     * a management token only for a code that carries this.
     */
    managementToken: boolean("management_token").notNull().default(false),
    expiresAt: tz("expires_at").notNull(),
    consumedAt: tz("consumed_at"),
    createdAt: createdAt(),
  },
  (table) => [
    index("cli_authorization_code_project_id_idx").on(table.projectId),
    index("cli_authorization_code_expires_at_idx").on(table.expiresAt),
  ],
);

/**
 * Pending CLI authorization requests, parked server-side while the user signs
 * in. The loopback redirect URI carries a port, and Better Auth rejects any
 * relative callbackURL whose query contains a colon, so the PKCE parameters
 * cannot ride through sign-in as query string. Only the opaque handle does.
 */
export const cliAuthorizationRequests = pgTable(
  "cli_authorization_request",
  {
    id: text("id").primaryKey(),
    redirectUri: text("redirect_uri").notNull(),
    codeChallenge: text("code_challenge").notNull(),
    state: text("state").notNull(),
    branch: text("branch"),
    /** The CLI asked for management access; carried through sign-in. */
    managementToken: boolean("management_token").notNull().default(false),
    expiresAt: tz("expires_at").notNull(),
    createdAt: createdAt(),
  },
  (table) => [index("cli_authorization_request_expires_at_idx").on(table.expiresAt)],
);

/**
 * Project-scoped credentials used by customer backends to call the
 * managed data plane. Raw tokens are returned once and never persisted.
 */
export const gatewayCredentialKind = pgEnum("gateway_credential_kind", ["server", "oauth"]);

export const gatewayCredentials = pgTable(
  "gateway_credential",
  {
    id: uuidPk(),
    projectId: projectRef(() => projects.id),
    createdByUserId: userRef("created_by_user_id"),
    label: text("label").notNull(),
    kind: gatewayCredentialKind("kind").notNull().default("server"),
    /**
     * Set when the app owns the credential rather than a member:
     * `jwt-issuer` is the credential a customer's JWT sign-in acts under, and
     * `signing-key` the one a managed signing key's tokens act under.
     * Its token is discarded at creation, it never expires, it is hidden from
     * the Keys page, and it is revoked with its owner.
     */
    managedBy: text("managed_by").$type<"jwt-issuer" | "signing-key">(),
    tenantAuthority: jsonb("tenant_authority_json")
      .$type<
        | { readonly kind: "trusted-server" }
        | { readonly kind: "bound"; readonly tenants: readonly string[] }
      >()
      .notNull()
      .default({ kind: "trusted-server" }),
    roles: jsonb("roles_json").$type<readonly string[]>().notNull().default([]),
    scopes: jsonb("scopes_json").$type<readonly string[]>().notNull().default([]),
    hashedToken: text("hashed_token").notNull().unique(),
    tokenPrefix: text("token_prefix").notNull(),
    expiresAt: tz("expires_at").notNull(),
    lastUsedAt: tz("last_used_at"),
    revokedAt: tz("revoked_at"),
    createdAt: createdAt(),
  },
  (table) => [
    index("gateway_credential_project_id_idx").on(table.projectId),
    check(
      "gateway_credential_managed_by_check",
      sql`${table.managedBy} IN ('jwt-issuer', 'signing-key')`,
    ),
  ],
);

/**
 * A customer's own tenant, registered for embedded chat (decision 0015 §2).
 * Embed tokens may only name an enabled tenant of their project.
 */
export const embedTenants = pgTable(
  "embed_tenant",
  {
    id: uuidPk(),
    projectId: projectRef(() => projects.id),
    /** The identifier tokens carry and the dataset tenant key is matched against. */
    tenantKey: text("tenant_key").notNull(),
    displayName: text("display_name").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    /** Registered by its first verified token rather than an Admin or sync. */
    firstUse: boolean("first_use").notNull().default(false),
    /**
     * An Admin removed it. The row stays, disabled, so the customer's next
     * token doesn't register it again; adding or syncing it brings it back.
     */
    removedAt: tz("removed_at"),
    /**
     * Decision 0024: the provider's note about this customer, shown
     * to the model on this tenant's chat turns only. Sanitised plain text
     * (`lib/customer-context/note.ts`); null is no note. Cleared on removal.
     */
    contextNote: text("context_note"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [uniqueIndex("embed_tenant_project_key_uidx").on(table.projectId, table.tenantKey)],
);

/**
 * What embedded end users holding it may see and do (decision 0015 §2–§3).
 * Every embed token names exactly one.
 */
export const embedPermissionSets = pgTable(
  "embed_permission_set",
  {
    id: uuidPk(),
    projectId: projectRef(() => projects.id),
    /** Stable handle the customer's backend mints with. */
    name: text("name").notNull(),
    label: text("label").notNull(),
    datasets: jsonb("datasets_json").$type<EmbedStoredPermissionDatasets>().notNull(),
    starterPrompts: jsonb("starter_prompts_json").$type<readonly string[]>().notNull().default([]),
    allowExport: boolean("allow_export").notNull().default(false),
    showQuery: boolean("show_query").notNull().default(true),
    modelTier: text("model_tier").$type<EmbedModelTier>().notNull().default("standard"),
    limits: jsonb("limits_json").$type<EmbedLimits>().notNull(),
    /** Incremented on every change; saves name the revision they edited. */
    revision: integer("revision").notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("embed_permission_set_project_name_uidx").on(table.projectId, table.name),
  ],
);

/**
 * Per-project embedding settings: the origins allowed to call the
 * end-user API from a browser and to frame the hosted embed. Theme settings
 * join this row.
 */
export const embedSettings = pgTable(
  "embed_settings",
  {
    id: uuidPk(),
    projectId: projectRef(() => projects.id),
    /** Canonical origins (`https://app.acme.com`, `https://*.acme.com`). */
    allowedOrigins: jsonb("allowed_origins_json").$type<readonly string[]>().notNull().default([]),
    /**
     * `automatic` registers a tenant on its first verified token;
     * `listed` refuses any tenant an Admin or sync hasn't registered.
     */
    tenantRegistration: text("tenant_registration")
      .$type<"automatic" | "listed">()
      .notNull()
      .default("automatic"),
    /**
     * How the member's app identifies its users (Customer access step
     * 2): customer JWTs, minted tokens, backend-only keys, or internal only
     * (a recorded skip). Null until chosen.
     */
    accessMode: text("access_mode").$type<CustomerAccessMode>(),
    /** The server key the step created for `minted` or `backend`, which Prove it runs under. */
    accessCredentialId: text("access_credential_id").references(() => gatewayCredentials.id, {
      onDelete: "set null",
    }),
    /** When, and by whom, the mode was last chosen. */
    accessCompletedAt: tz("access_completed_at"),
    accessCompletedByUserId: text("access_completed_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    /**
     * Each tenant's gateway rate (executions a minute) and UTC-day
     * quota in this project, set in Customer access. Null keeps the
     * organisation's default (`SharedGatewayLimits.tenant`).
     */
    tenantRequestsPerMinute: integer("tenant_requests_per_minute"),
    tenantDailyExecutions: integer("tenant_daily_executions"),
    /**
     * Each tenant's embedded chat allowance a UTC month, in weighted
     * tokens, set in Customer access. Null keeps `DEFAULT_TENANT_TOKENS_PER_MONTH`.
     */
    tenantChatTokensPerMonth: integer("tenant_chat_tokens_per_month"),
    /**
     * Decision 0024: the provider's note about all of this project's
     * customers, shown to the model on every embedded chat turn. Sanitised
     * plain text (`lib/customer-context/note.ts`); null is no note.
     */
    allCustomersContextNote: text("all_customers_context_note"),
    revision: integer("revision").notNull().default(1),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("embed_settings_project_uidx").on(table.projectId),
    check(
      "embed_settings_tenant_registration_check",
      sql`${table.tenantRegistration} IN ('automatic', 'listed')`,
    ),
    check(
      "embed_settings_access_mode_check",
      sql`${table.accessMode} IS NULL OR ${table.accessMode} IN ('jwt', 'minted', 'backend', 'internal')`,
    ),
    check(
      "embed_settings_tenant_requests_per_minute_check",
      sql`${table.tenantRequestsPerMinute} IS NULL OR ${table.tenantRequestsPerMinute} BETWEEN 1 AND 1000000`,
    ),
    check(
      "embed_settings_tenant_daily_executions_check",
      sql`${table.tenantDailyExecutions} IS NULL OR ${table.tenantDailyExecutions} BETWEEN 1 AND 1000000`,
    ),
    check(
      "embed_settings_tenant_chat_tokens_per_month_check",
      sql`${table.tenantChatTokensPerMonth} IS NULL OR ${table.tenantChatTokensPerMonth} BETWEEN 1 AND 1000000000`,
    ),
  ],
);

/**
 * A customer's own identity provider, trusted to sign end-user tokens for
 * embedded chat (decision 0015 §1). At most one per project.
 * Its tokens act under `credentialId`, exactly as tokens that credential mints.
 */
export const embedJwtIssuers = pgTable(
  "embed_jwt_issuer",
  {
    id: uuidPk(),
    projectId: projectRef(() => projects.id),
    credentialId: text("credential_id")
      .notNull()
      .references(() => gatewayCredentials.id, { onDelete: "cascade" }),
    issuer: text("issuer").notNull(),
    audience: text("audience").notNull(),
    jwksUri: text("jwks_uri").notNull(),
    algorithms: jsonb("algorithms_json").$type<readonly string[]>().notNull(),
    subjectClaim: text("subject_claim").notNull().default("sub"),
    tenantClaim: text("tenant_claim").notNull(),
    /** Claim naming the permission set; without it every token uses the default. */
    permissionSetClaim: text("permission_set_claim"),
    defaultPermissionSetId: text("default_permission_set_id").references(
      () => embedPermissionSets.id,
      { onDelete: "set null" },
    ),
    /** Claim carrying enforced constraints in the embed constraint shape. */
    constraintsClaim: text("constraints_claim"),
    /** Longest lifetime (exp − iat) accepted, whatever the provider issues. */
    maxTokenLifetimeSeconds: integer("max_token_lifetime_seconds").notNull().default(3_600),
    revision: integer("revision").notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [uniqueIndex("embed_jwt_issuer_project_uidx").on(table.projectId)],
);

/**
 * The customer's own OpenID Connect provider, through which their
 * tenants' users sign in to MCP on the customer origin. At most one per
 * project. It reads the tenant, subject and permission set with the
 * project's JWT issuer mapping, and goes when that issuer does.
 * The client secret is encrypted like ClickHouse passwords and never returned.
 */
export const embedOidcClients = pgTable(
  "embed_oidc_client",
  {
    id: uuidPk(),
    projectId: projectRef(() => projects.id),
    jwtIssuerId: text("jwt_issuer_id")
      .notNull()
      .references(() => embedJwtIssuers.id, { onDelete: "cascade" }),
    /** Exactly as the provider's discovery document states it. */
    issuer: text("issuer").notNull(),
    authorizationEndpoint: text("authorization_endpoint").notNull(),
    tokenEndpoint: text("token_endpoint").notNull(),
    jwksUri: text("jwks_uri").notNull(),
    /** Asymmetric ID token algorithms the provider and the app both accept. */
    idTokenAlgorithms: jsonb("id_token_algorithms_json").$type<readonly string[]>().notNull(),
    tokenEndpointAuthMethod: text("token_endpoint_auth_method")
      .$type<"client_secret_basic" | "client_secret_post">()
      .notNull(),
    clientId: text("client_id").notNull(),
    clientSecret: jsonb("client_secret_json").$type<EncryptedSecretPayload>().notNull(),
    scopes: jsonb("scopes_json").$type<readonly string[]>().notNull(),
    revision: integer("revision").notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("embed_oidc_client_project_uidx").on(table.projectId),
    check(
      "embed_oidc_client_auth_method_check",
      sql`${table.tokenEndpointAuthMethod} IN ('client_secret_basic', 'client_secret_post')`,
    ),
  ],
);

/**
 * A managed signing key (decision 0019 §15): an Ed25519 key pair the app
 * generated for the customer's backend to sign agent tokens with. Only the
 * public key is stored; the private key was shown once. Tokens name it in
 * their `kid` header and act under `credentialId`, a credential the app owns
 * and revokes with the key. Several may be active at once, for rotation.
 * Separate from the project's JWT issuer, which it never replaces.
 */
export const projectSigningKeys = pgTable(
  "project_signing_key",
  {
    id: uuidPk(),
    projectId: projectRef(() => projects.id),
    /** The JWT `kid` tokens name it by; unique across projects. */
    kid: text("kid").notNull(),
    label: text("label").notNull(),
    /** The Ed25519 public key: the JWK `x` member, base64url. */
    publicKey: text("public_key").notNull(),
    credentialId: text("credential_id")
      .notNull()
      .references(() => gatewayCredentials.id, { onDelete: "cascade" }),
    createdByUserId: userRef("created_by_user_id"),
    createdAt: createdAt(),
    /** Set once; its tokens are refused from then on, whatever their `exp`. */
    revokedAt: tz("revoked_at"),
  },
  (table) => [
    uniqueIndex("project_signing_key_kid_uidx").on(table.kid),
    index("project_signing_key_project_id_idx").on(table.projectId),
  ],
);

/**
 * An MCP client registered with the customer origin's tenant authorization
 * server (RFC 7591). Its id is the client_id; a confidential client's
 * secret is stored hashed.
 */
export const tenantMcpClients = pgTable(
  "tenant_mcp_client",
  {
    id: text("id").primaryKey(),
    projectId: projectRef(() => projects.id),
    clientName: text("client_name").notNull(),
    redirectUris: jsonb("redirect_uris_json").$type<readonly string[]>().notNull(),
    tokenEndpointAuthMethod: text("token_endpoint_auth_method")
      .$type<"none" | "client_secret_basic" | "client_secret_post">()
      .notNull(),
    hashedSecret: text("hashed_secret"),
    createdAt: createdAt(),
  },
  (table) => [
    index("tenant_mcp_client_project_idx").on(table.projectId),
    check(
      "tenant_mcp_client_auth_method_check",
      sql`${table.tokenEndpointAuthMethod} IN ('none', 'client_secret_basic', 'client_secret_post')`,
    ),
  ],
);

/** Where a tenant MCP sign-in's tokens are accepted. */
export type TenantMcpAudience = "customer_origin" | "app";

/**
 * One tenant sign-in in progress: the MCP client's request, bound to
 * the browser that approved it, then the customer provider's round trip, then
 * the authorization code. Every secret in it is a hash, and it expires.
 */
export const tenantMcpAuthorizations = pgTable(
  "tenant_mcp_authorization",
  {
    id: uuidPk(),
    projectId: projectRef(() => projects.id),
    /**
     * `consent` shown → `upstream` at the customer's provider → `callback`
     * being verified → `code` issued → `done`. Each step is one conditional
     * update, so no step can be replayed or raced. A sign-in started from the
     * hypequery app begins at `handoff`, until the browser reaches the
     * customer origin.
     */
    stage: text("stage")
      .$type<"handoff" | "consent" | "upstream" | "callback" | "code" | "done">()
      .notNull(),
    /**
     * Who redeems the code: an MCP client of the customer origin's own `/mcp`,
     * or one of the hypequery app's `/mcp` on the app origin. Each
     * token endpoint redeems only its own.
     */
    audience: text("audience").$type<TenantMcpAudience>().notNull().default("customer_origin"),
    clientId: text("client_id").notNull(),
    clientName: text("client_name").notNull(),
    redirectUri: text("redirect_uri").notNull(),
    /** The MCP client's own `state`, echoed back to it. */
    clientState: text("client_state"),
    codeChallenge: text("code_challenge").notNull(),
    /** Hash of the cookie set on the browser that saw the consent screen. */
    browserBindingHash: text("browser_binding_hash").notNull(),
    /** Hash of the `state` sent to the customer's provider. */
    upstreamStateHash: text("upstream_state_hash").unique(),
    codeHash: text("code_hash").unique(),
    subject: text("subject"),
    subjectLabel: text("subject_label"),
    tenantKey: text("tenant_key"),
    permissionSetId: text("permission_set_id"),
    constraints: jsonb("constraints_json").$type<readonly EmbedConstraint[]>(),
    upstreamRefreshToken: jsonb("upstream_refresh_token_json").$type<EncryptedSecretPayload>(),
    expiresAt: tz("expires_at").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    index("tenant_mcp_authorization_project_idx").on(table.projectId, table.expiresAt),
    check(
      "tenant_mcp_authorization_stage_check",
      sql`${table.stage} IN ('handoff', 'consent', 'upstream', 'callback', 'code', 'done')`,
    ),
    check(
      "tenant_mcp_authorization_audience_check",
      sql`${table.audience} IN ('customer_origin', 'app')`,
    ),
  ],
);

/**
 * A tenant user's MCP access: one signed-in end user of one tenant,
 * under one permission set, through one MCP client. Revoked by an Admin, by
 * disabling or removing the tenant, or when the customer's provider stops
 * renewing it.
 */
export const tenantMcpGrants = pgTable(
  "tenant_mcp_grant",
  {
    id: uuidPk(),
    projectId: projectRef(() => projects.id),
    oidcClientId: text("oidc_client_id")
      .notNull()
      .references(() => embedOidcClients.id, { onDelete: "cascade" }),
    issuer: text("issuer").notNull(),
    /** The customer's identifier for the user; never written to request logs. */
    subject: text("subject").notNull(),
    /** The user's email or name from the ID token, for Admins to recognise them. */
    subjectLabel: text("subject_label"),
    tenantKey: text("tenant_key").notNull(),
    permissionSetId: text("permission_set_id")
      .notNull()
      .references(() => embedPermissionSets.id, { onDelete: "cascade" }),
    constraints: jsonb("constraints_json").$type<readonly EmbedConstraint[]>().notNull(),
    clientId: text("client_id").notNull(),
    clientName: text("client_name").notNull(),
    /**
     * Where its tokens are accepted: the customer origin's `/mcp`, or the
     * hypequery app's `/mcp`. Never both.
     */
    audience: text("audience").$type<TenantMcpAudience>().notNull().default("customer_origin"),
    upstreamRefreshToken: jsonb("upstream_refresh_token_json").$type<EncryptedSecretPayload>(),
    /** When the user last signed in at the customer's provider. */
    authenticatedAt: tz("authenticated_at").notNull(),
    createdAt: createdAt(),
    lastUsedAt: tz("last_used_at"),
    revokedAt: tz("revoked_at"),
    revokedReason: text("revoked_reason"),
  },
  (table) => [
    uniqueIndex("tenant_mcp_grant_identity_uidx").on(
      table.projectId,
      table.issuer,
      table.subject,
      table.tenantKey,
      table.permissionSetId,
      table.clientId,
      table.audience,
    ),
    index("tenant_mcp_grant_tenant_idx").on(table.projectId, table.tenantKey),
    check("tenant_mcp_grant_audience_check", sql`${table.audience} IN ('customer_origin', 'app')`),
  ],
);

/**
 * Whether a project's customers can find it from the hypequery app
 * (decision 0019 §13). Absent or not enabled, the company is unlisted:
 * discovery never returns it, and the app starts no new sign-ins for it.
 * Existing grants are unaffected either way. Domains are lowercased hostnames,
 * never public webmail.
 */
export const customerAppListings = pgTable(
  "customer_app_listing",
  {
    id: uuidPk(),
    projectId: projectRef(() => projects.id),
    enabled: boolean("enabled").notNull().default(false),
    displayName: text("display_name").notNull(),
    discoveryDomains: jsonb("discovery_domains_json")
      .$type<readonly string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    revision: integer("revision").notNull().default(1),
    updatedByUserId: text("updated_by_user_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("customer_app_listing_project_uidx").on(table.projectId),
    index("customer_app_listing_name_idx").on(sql`lower(${table.displayName}) text_pattern_ops`),
    index("customer_app_listing_domains_idx").using("gin", table.discoveryDomains),
  ],
);

/**
 * Tokens of a tenant MCP grant, hashed. Access tokens (`hqmcu_`)
 * live ten minutes. Refresh tokens rotate within a family; presenting one
 * that was already rotated revokes the whole family.
 */
export const tenantMcpTokens = pgTable(
  "tenant_mcp_token",
  {
    id: uuidPk(),
    grantId: text("grant_id")
      .notNull()
      .references(() => tenantMcpGrants.id, { onDelete: "cascade" }),
    familyId: text("family_id").notNull(),
    kind: text("kind").$type<"access" | "refresh">().notNull(),
    hashedToken: text("hashed_token").notNull().unique(),
    expiresAt: tz("expires_at").notNull(),
    rotatedAt: tz("rotated_at"),
    revokedAt: tz("revoked_at"),
    createdAt: createdAt(),
  },
  (table) => [
    index("tenant_mcp_token_grant_idx").on(table.grantId),
    index("tenant_mcp_token_family_idx").on(table.familyId),
    check("tenant_mcp_token_kind_check", sql`${table.kind} IN ('access', 'refresh')`),
  ],
);

/**
 * An end user's analysis (decision 0015 §7): the current document and its
 * revision. Owned by one end user — (project, tenant, subject) — and
 * always live against Published.
 */
export const embedAnalyses = pgTable(
  "embed_analysis",
  {
    id: uuidPk(),
    projectId: projectRef(() => projects.id),
    tenantKey: text("tenant_key").notNull(),
    ownerSubject: text("owner_subject").notNull(),
    title: text("title").notNull(),
    document: jsonb("document_json").$type<AnalysisDocument>().notNull(),
    revision: integer("revision").notNull().default(1),
    /** Set while the owner shares it with everyone in their tenant (decision 0015 §7). */
    sharedAt: tz("shared_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("embed_analysis_owner_idx").on(
      table.projectId,
      table.tenantKey,
      table.ownerSubject,
      table.updatedAt,
    ),
    // The tenant's shared list, newest first.
    index("embed_analysis_shared_idx")
      .on(table.projectId, table.tenantKey, table.updatedAt)
      .where(sql`${table.sharedAt} IS NOT NULL`),
  ],
);

/** Every saved revision of an analysis, so its history can be browsed and restored. */
export const embedAnalysisVersions = pgTable(
  "embed_analysis_version",
  {
    analysisId: text("analysis_id")
      .notNull()
      .references(() => embedAnalyses.id, { onDelete: "cascade" }),
    revision: integer("revision").notNull(),
    document: jsonb("document_json").$type<AnalysisDocument>().notNull(),
    /** Who made the change: the end user directly, or the assistant on their behalf. */
    author: text("author").$type<"user" | "assistant">().notNull(),
    createdAt: createdAt(),
  },
  (table) => [primaryKey({ columns: [table.analysisId, table.revision] })],
);

/**
 * An app dashboard (decision 0014 §5): an analysis document always
 * live on Published, owned by the member who created it (decision 0022 §5).
 * Private to its owner until shared; a shared dashboard is read-only to the
 * project's other members. Saves are revision-guarded.
 */
export const cloudDashboards = pgTable(
  "cloud_dashboard",
  {
    id: uuidPk(),
    projectId: projectRef(() => projects.id),
    createdByUserId: text("created_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    updatedByUserId: text("updated_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    title: text("title").notNull(),
    document: jsonb("document_json").$type<AnalysisDocument>().notNull(),
    revision: integer("revision").notNull().default(1),
    /** Set while the owner shares it with the project (read-only); null means private. */
    sharedAt: tz("shared_at"),
    /**
     * The owner's chat that created or last changed it: "Edit with chat"
     * reopens it, the way a Claude artifact belongs to its conversation. Null
     * when none did, or that chat was deleted; the next chat to change it
     * becomes its home.
     */
    homeThreadId: text("home_thread_id").references(() => assistantThreads.id, {
      onDelete: "set null",
    }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("cloud_dashboard_project_idx").on(table.projectId, table.updatedAt)],
);

/** Every saved revision of a dashboard, with who made it, so it can be browsed and restored. */
export const cloudDashboardVersions = pgTable(
  "cloud_dashboard_version",
  {
    dashboardId: text("dashboard_id")
      .notNull()
      .references(() => cloudDashboards.id, { onDelete: "cascade" }),
    revision: integer("revision").notNull(),
    document: jsonb("document_json").$type<AnalysisDocument>().notNull(),
    /** The member directly, or the assistant on their behalf. */
    author: text("author").$type<"user" | "assistant">().notNull(),
    userId: text("user_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (table) => [primaryKey({ columns: [table.dashboardId, table.revision] })],
);

/**
 * A group of organisation members, for limiting dashboards by tag and datasets.
 * Any instance may hold groups; creating and filling them is in `ee/dashboard-access`.
 */
export const memberGroups = pgTable(
  "member_group",
  {
    id: uuidPk(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => authOrganization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("member_group_name_unique").on(table.organizationId, sql`lower(${table.name})`),
  ],
);

/** Who is in a group. It names the membership, not the user: leaving the organisation ends it. */
export const memberGroupMembers = pgTable(
  "member_group_member",
  {
    groupId: text("group_id")
      .notNull()
      .references(() => memberGroups.id, { onDelete: "cascade" }),
    memberId: text("member_id")
      .notNull()
      .references(() => authMember.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.groupId, table.memberId] }),
    index("member_group_member_member_idx").on(table.memberId),
  ],
);

/** A tag members put on dashboards to find them: one list for the organisation. */
export const dashboardTags = pgTable(
  "dashboard_tag",
  {
    id: uuidPk(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => authOrganization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /**
     * Set once the tag is limited to groups, and cleared only by an Owner or
     * Admin. Kept apart from the grants, so a tag whose last group is deleted
     * stays restricted instead of opening to everyone.
     */
    restrictedAt: tz("restricted_at"),
    createdByUserId: text("created_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("dashboard_tag_name_unique").on(table.organizationId, sql`lower(${table.name})`),
  ],
);

/** The tags on a dashboard. Not part of its document, so no save or restore changes them. */
export const cloudDashboardTags = pgTable(
  "cloud_dashboard_tag",
  {
    dashboardId: text("dashboard_id")
      .notNull()
      .references(() => cloudDashboards.id, { onDelete: "cascade" }),
    tagId: text("tag_id")
      .notNull()
      .references(() => dashboardTags.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.dashboardId, table.tagId] }),
    index("cloud_dashboard_tag_tag_idx").on(table.tagId),
  ],
);

/** The groups a restricted tag is open to (`lib/dashboards/access.ts` enforces it). */
export const dashboardTagGrants = pgTable(
  "dashboard_tag_grant",
  {
    tagId: text("tag_id")
      .notNull()
      .references(() => dashboardTags.id, { onDelete: "cascade" }),
    groupId: text("group_id")
      .notNull()
      .references(() => memberGroups.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.tagId, table.groupId] }),
    index("dashboard_tag_grant_group_idx").on(table.groupId),
  ],
);

/**
 * A dataset limited to groups of members (`lib/dataset-access` enforces it). A
 * dataset has no id of its own, so the limit remembers its name and tables,
 * and every dataset the live release had when it was made: when the first two
 * stop matching, whatever is new since is closed too. The row, not its grants,
 * is the limit, so losing the last group doesn't open the dataset.
 */
export const datasetLimits = pgTable(
  "dataset_limit",
  {
    id: uuidPk(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    datasetName: text("dataset_name").notNull(),
    sourceTables: jsonb("source_tables").$type<readonly string[]>().notNull(),
    knownDatasets: jsonb("known_datasets").$type<readonly DatasetIdentity[]>().notNull(),
    createdByUserId: text("created_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: createdAt(),
  },
  (table) => [uniqueIndex("dataset_limit_name_unique").on(table.projectId, table.datasetName)],
);

/** The groups a limited dataset is open to. */
export const datasetLimitGrants = pgTable(
  "dataset_limit_grant",
  {
    limitId: text("limit_id")
      .notNull()
      .references(() => datasetLimits.id, { onDelete: "cascade" }),
    groupId: text("group_id")
      .notNull()
      .references(() => memberGroups.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.limitId, table.groupId] }),
    index("dataset_limit_grant_group_idx").on(table.groupId),
  ],
);

/** The project's dashboard theme: one palette for every dashboard. */
export const cloudDashboardTheme = pgTable("cloud_dashboard_theme", {
  id: uuidPk(),
  projectId: text("project_id")
    .notNull()
    .unique()
    .references(() => projects.id, { onDelete: "cascade" }),
  palette: text("palette").notNull(),
  /** Up to eight `#rrggbb` colours per scheme when `palette` is "custom". */
  custom: jsonb("custom_json").$type<CustomColors | null>(),
  revision: integer("revision").notNull().default(1),
  updatedByUserId: text("updated_by_user_id").references(() => user.id, {
    onDelete: "set null",
  }),
  updatedAt: updatedAt(),
});

/**
 * An end user's embedded chat thread (decision 0015 §9). Held on the server:
 * the browser sends only new text, so it can never forge a tool result.
 * Private to its end user; expires after 90 days without activity.
 */
export const embedThreads = pgTable(
  "embed_thread",
  {
    id: uuidPk(),
    projectId: projectRef(() => projects.id),
    tenantKey: text("tenant_key").notNull(),
    ownerSubject: text("owner_subject").notNull(),
    /**
     * The permission set and enforced constraints the thread was written
     * under (`threadAccessKey`): it opens only under the same access.
     * Null for threads from before access keys, until their next turn.
     */
    accessKey: text("access_key"),
    title: text("title").notNull(),
    /** The number of turns stored; each turn's messages are appended after it. */
    messageCount: integer("message_count").notNull().default(0),
    lastActivityAt: tz("last_activity_at").notNull().defaultNow(),
    /**
     * Hidden from the end user once set; the thread-retention job removes it
     * a day later. The daily message limit counts `embed_message_usage`,
     * so deleting a thread doesn't reset it.
     */
    deletedAt: tz("deleted_at"),
    /** Set while a turn runs, so a second concurrent turn is refused before any model call. */
    turnStartedAt: tz("turn_started_at"),
    createdAt: createdAt(),
  },
  (table) => [
    index("embed_thread_owner_idx").on(
      table.projectId,
      table.tenantKey,
      table.ownerSubject,
      table.lastActivityAt,
    ),
  ],
);

/**
 * Messages each end user sent per UTC day, reserved before the model runs,
 * so refused, failed or abandoned turns still count against the limit.
 */
export const embedMessageUsage = pgTable(
  "embed_message_usage",
  {
    projectId: projectRef(() => projects.id),
    tenantKey: text("tenant_key").notNull(),
    ownerSubject: text("owner_subject").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    count: integer("count").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.tenantKey, table.ownerSubject, table.day] }),
  ],
);

/**
 * Embedded chat usage per tenant and UTC day: messages reserved, the
 * tenant's `messagesPerTenantPerDay` counter, and the model tokens its turns
 * used, the per-tenant and per-organization token caps' counter and the Usage
 * page's source. A tenant is one tenant key in one project, as in
 * `embed_tenant`. No end user is stored. Organization and project IDs are
 * snapshots without foreign keys, like `usage_meter_event`, so usage outlives
 * the resources it names; thread retention does not delete it, and the
 * data-retention job keeps thirteen months.
 */
export const embedChatUsage = pgTable(
  "embed_chat_usage",
  {
    organizationId: text("organization_id").notNull(),
    projectId: text("project_id").notNull(),
    tenantKey: text("tenant_key").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    messages: integer("messages").notNull().default(0),
    /** Uncached input tokens, as the Messages API reports `input_tokens`. */
    inputTokens: bigint("input_tokens", { mode: "number" }).notNull().default(0),
    cacheCreationInputTokens: bigint("cache_creation_input_tokens", { mode: "number" })
      .notNull()
      .default(0),
    cacheReadInputTokens: bigint("cache_read_input_tokens", { mode: "number" })
      .notNull()
      .default(0),
    outputTokens: bigint("output_tokens", { mode: "number" }).notNull().default(0),
    /** What the caps count: `weightedTokens`, cache reads at a tenth (as the app's own chat). */
    weightedTokens: bigint("weighted_tokens", { mode: "number" }).notNull().default(0),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.tenantKey, table.day] }),
    index("embed_chat_usage_org_day_idx").on(table.organizationId, table.day),
  ],
);

/** One Messages API turn of a thread, stored exactly as sent or received. */
export const embedThreadMessages = pgTable(
  "embed_thread_message",
  {
    threadId: text("thread_id")
      .notNull()
      .references(() => embedThreads.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    role: text("role").$type<"user" | "assistant">().notNull(),
    content: jsonb("content_json").$type<BetaMessageParam["content"]>().notNull(),
    /** Set on the end user's own text turns, which count toward their daily limit. */
    fromEndUser: boolean("from_end_user").notNull().default(false),
    createdAt: createdAt(),
  },
  (table) => [primaryKey({ columns: [table.threadId, table.seq] })],
);

/**
 * Dormant custom OAuth server table, retained through the Better Auth cutover.
 * New clients use mcpOAuthClient from mcp-oauth-schema.ts.
 */
export const oauthClients = pgTable("oauth_client", {
  id: text("id").primaryKey(),
  clientName: text("client_name").notNull(),
  redirectUris: jsonb("redirect_uris_json").$type<readonly string[]>().notNull(),
  createdAt: createdAt(),
});

/**
 * Dormant authorization-request table from the former custom OAuth server.
 */
export const oauthAuthorizationRequests = pgTable(
  "oauth_authorization_request",
  {
    id: text("id").primaryKey(),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClients.id, { onDelete: "cascade" }),
    redirectUri: text("redirect_uri").notNull(),
    codeChallenge: text("code_challenge").notNull(),
    state: text("state"),
    resource: text("resource").notNull(),
    expiresAt: tz("expires_at").notNull(),
    createdAt: createdAt(),
  },
  (table) => [index("oauth_authorization_request_expires_at_idx").on(table.expiresAt)],
);

/**
 * Dormant authorization-code table from the former custom OAuth server.
 */
export const oauthAuthorizationCodes = pgTable(
  "oauth_authorization_code",
  {
    id: uuidPk(),
    hashedCode: text("hashed_code").notNull().unique(),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClients.id, { onDelete: "cascade" }),
    projectId: projectRef(() => projects.id),
    userId: userRef("user_id", "cascade"),
    redirectUri: text("redirect_uri").notNull(),
    codeChallenge: text("code_challenge").notNull(),
    resource: text("resource").notNull(),
    roles: jsonb("roles_json").$type<readonly string[]>().notNull(),
    scopes: jsonb("scopes_json").$type<readonly string[]>().notNull(),
    tenants: jsonb("tenants_json").$type<readonly string[]>().notNull(),
    expiresAt: tz("expires_at").notNull(),
    consumedAt: tz("consumed_at"),
    createdAt: createdAt(),
  },
  (table) => [index("oauth_authorization_code_expires_at_idx").on(table.expiresAt)],
);

/**
 * Dormant grant table from the former custom OAuth server. New grants live in
 * mcpOAuthGrant and Better Auth owns their access and refresh tokens.
 */
export const oauthGrants = pgTable(
  "oauth_grant",
  {
    id: uuidPk(),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClients.id, { onDelete: "cascade" }),
    credentialId: text("credential_id")
      .notNull()
      .unique()
      .references(() => gatewayCredentials.id, { onDelete: "cascade" }),
    resource: text("resource").notNull(),
    hashedRefreshToken: text("hashed_refresh_token").notNull().unique(),
    /** The token this one replaced; presenting it again revokes the grant. */
    previousHashedRefreshToken: text("previous_hashed_refresh_token"),
    refreshExpiresAt: tz("refresh_expires_at").notNull(),
    /** The grant cannot be refreshed past this, however often it is used. */
    absoluteExpiresAt: tz("absolute_expires_at").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    index("oauth_grant_previous_hashed_refresh_token_idx").on(table.previousHashedRefreshToken),
  ],
);

/**
 * Shared gateway rate buckets, one row per bucket key. `tat` is the
 * generic cell rate algorithm's theoretical arrival time: a request is admitted
 * while `tat` is no more than the burst tolerance ahead of now.
 */
export const gatewayRateBuckets = pgTable(
  "gateway_rate_bucket",
  {
    key: text("key").primaryKey(),
    tat: tz("tat").notNull(),
  },
  (table) => [index("gateway_rate_bucket_tat_idx").on(table.tat)],
);

/**
 * Shared gateway concurrency, one row per key. Each lease is `id@expiryMillis`;
 * expired leases are dropped whenever the row is next written, so a gateway
 * instance that dies mid-request cannot hold capacity for longer than a lease.
 */
export const gatewayConcurrency = pgTable("gateway_concurrency", {
  key: text("key").primaryKey(),
  leases: text("leases").array().notNull(),
});

/**
 * Shared gateway daily quotas, one row per key and UTC day. `count` is
 * the admissions so far that day; a request is admitted while it is below the
 * quota. Keys name what is counted (`quota:user:<organization>:<user>`), never
 * a query or a credential. Past days are swept, so this is not usage history:
 * billing reads `usage_meter_event`.
 */
export const gatewayDailyQuotas = pgTable(
  "gateway_daily_quota",
  {
    key: text("key").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    count: integer("count").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.key, table.day] }),
    index("gateway_daily_quota_day_idx").on(table.day),
  ],
);

/**
 * The assigned commercial plan (values match `lib/billing/plan-catalog.ts`)
 * and optional operator overrides. Missing rows mean the private-beta plan,
 * preserving the existing gateway allowance. Safety limits for a caller and a
 * project remain deployment defaults.
 */
export const organizationPlan = pgEnum("organization_plan", [
  "beta",
  "starter",
  "pro",
  "self_hosted",
]);

export const organizationGatewayLimits = pgTable("organization_gateway_limit", {
  organizationId: text("organization_id")
    .primaryKey()
    .references(() => authOrganization.id, { onDelete: "cascade" }),
  plan: organizationPlan("plan").notNull().default("beta"),
  limits: jsonb("limits_json").$type<Record<string, unknown>>().notNull(),
  updatedAt: updatedAt(),
});

/**
 * An organisation's commercial plan and its Stripe subscription
 * (decision 0014 §7). An organisation without a row is on the default plan.
 *
 * `plan` is the plan the subscription's price grants, written by the Stripe
 * webhook; `status` is Stripe's subscription status. A row with no
 * subscription is an assignment made by hand (an early sale or Enterprise
 * contract) and is honoured as is. What the organisation is actually entitled
 * to is computed at read time (`effectivePlan`), so a payment grace period
 * ends without a scheduled job.
 */
export const organizationSubscriptions = pgTable(
  "organization_subscription",
  {
    organizationId: text("organization_id")
      .primaryKey()
      .references(() => authOrganization.id, { onDelete: "cascade" }),
    plan: organizationPlan("plan").notNull().default("beta"),
    stripeCustomerId: text("stripe_customer_id").unique(),
    stripeSubscriptionId: text("stripe_subscription_id").unique(),
    stripePriceId: text("stripe_price_id"),
    billingInterval: text("billing_interval").$type<"month" | "year">(),
    status: text("status"),
    cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
    currentPeriodEnd: timestamp("current_period_end", { mode: "date", withTimezone: true }),
    /** When the subscription first went `past_due`; cleared once it is paid. */
    pastDueSince: timestamp("past_due_since", { mode: "date", withTimezone: true }),
    /**
     * When the organisation's trial ends; null has no end date. Read
     * only while the organisation is on `beta`, so a subscription that ends
     * after it returns to a trial that has already ended.
     */
    trialEndsAt: timestamp("trial_ends_at", { mode: "date", withTimezone: true }),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { mode: "date", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      "organization_subscription_interval_check",
      sql`${table.billingInterval} IS NULL OR ${table.billingInterval} IN ('month', 'year')`,
    ),
  ],
);

/**
 * Stripe webhook events already applied, so a redelivered event is a no-op.
 *The organisation is recorded when the event resolved to one.
 */
export const stripeWebhookEvents = pgTable("stripe_webhook_event", {
  id: text("id").primaryKey(),
  type: text("type").notNull(),
  organizationId: text("organization_id").references(() => authOrganization.id, {
    onDelete: "set null",
  }),
  processedAt: timestamp("processed_at", { mode: "date", withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * One MCP client's session with the hosted gateway.
 *
 * The MCP transport is constructed fresh for every request — the SDK requires
 * that, since reusing a stateless transport collides message ids between
 * clients — so the session cannot live in a transport instance. It lives here,
 * which also makes it survive the gateway being multi-instance and recycled.
 *
 * The column that matters is `listedActivationRevision`: the generation whose
 * tool manifest this client was last handed. A query arriving against a
 * different active generation was built from schemas that no longer describe
 * the deployment, which is what decision 0002 exists to catch. Recording it
 * server-side is what lets any spec-compliant client be pinned without having
 * to echo a revision it was never asked to remember.
 */
export const mcpSessions = pgTable(
  "mcp_session",
  {
    id: text("id").primaryKey(),
    projectId: projectRef(() => projects.id),
    /**
     * Which credential or user opened it, so a session cannot be replayed by a
     * different caller who merely learned its id.
     */
    actorKind: text("actor_kind").notNull(),
    actorId: text("actor_id").notNull(),
    /** Null until the client lists tools; a session that never listed is unpinned. */
    listedActivationRevision: text("listed_activation_revision"),
    listedAt: tz("listed_at"),
    expiresAt: tz("expires_at").notNull(),
    closedAt: tz("closed_at"),
    createdAt: createdAt(),
  },
  (table) => [index("mcp_session_project_id_idx").on(table.projectId)],
);

/**
 * Best-effort request history for the managed gateway. Only validated dataset
 * semantic queries are retained for owner/admin inspection. Response bodies,
 * authorization headers, and URL query parameters are never persisted.
 */
export const gatewayRequestLogs = pgTable(
  "gateway_request_log",
  {
    requestId: text("request_id").primaryKey(),
    traceId: text("trace_id"),
    draftId: text("draft_id"),
    projectId: projectRef(() => projects.id),
    transport: text("transport").$type<"rest" | "mcp">().notNull().default("rest"),
    operation: text("operation").$type<RequestLogOperation>().notNull().default("dataset-query"),
    datasetName: text("dataset_name"),
    activationRevision: text("activation_revision"),
    releaseIdentity: text("release_identity"),
    method: text("method").notNull(),
    path: text("path").notNull(),
    requestBody: jsonb("request_body").$type<unknown>(),
    requestBodyValidated: boolean("request_body_validated").notNull().default(false),
    status: integer("status").notNull(),
    durationMs: integer("duration_ms").notNull(),
    responseBytes: integer("response_bytes"),
    cacheStatus: text("cache_status").notNull().default("not-applicable"),
    actorKind: text("actor_kind").notNull(),
    actorId: text("actor_id").notNull(),
    tenantId: text("tenant_id"),
    /**
     * The end user a token acted for, as the ledger's pseudonym
     * (`usageSubjectHash`), never the customer's identifier itself; decision
     * 0015 §2 keeps the subject out of request logs. `actor_id` stays the
     * credential the end user acted under.
     */
    endUserSubjectHash: text("end_user_subject_hash"),
    /**
     * The tenant MCP grant the end user signed in with, if any. Not a foreign
     * key: history outlives the grant. Admins see the grant's own label while
     * it exists, read at display time and never copied here.
     */
    tenantMcpGrantId: text("tenant_mcp_grant_id"),
    outcomeCategory: text("outcome_category").$type<RequestLogOutcomeCategory>(),
    failureCode: text("failure_code"),
    /**
     * Where in the request a failure points: the input path and the
     * fields refused, as the caller was told. Names from the caller's own
     * query, never SQL or provider text.
     */
    failureDetail: jsonb("failure_detail").$type<RequestLogFailureDetail>(),
    /** Which app screen asked: a dashboard tile, so Logs can name it. */
    origin: jsonb("origin").$type<RequestLogOrigin>(),
    responseRows: integer("response_rows"),
    startedAt: tz("started_at").notNull().defaultNow(),
    completedAt: tz("completed_at"),
  },
  (table) => [
    index("gateway_request_log_project_started_idx").on(table.projectId, table.startedAt),
    index("gateway_request_log_project_status_started_idx").on(
      table.projectId,
      table.status,
      table.startedAt,
    ),
    index("gateway_request_log_project_cache_started_idx").on(
      table.projectId,
      table.cacheStatus,
      table.startedAt,
    ),
    index("gateway_request_log_project_tenant_started_idx").on(
      table.projectId,
      table.tenantId,
      table.startedAt,
    ),
  ],
);

/**
 * Assistant request history: one row per app chat or embedded chat
 * turn. Metadata only, by construction: there is no column for the prompt,
 * the model's reply, tool arguments or result rows. `tool_calls` holds tool
 * names, their outcome and the gateway request IDs their queries were logged
 * under. Retained like `gateway_request_log` (seven days, same cleanup job).
 */
export const assistantRequestLogs = pgTable(
  "assistant_request_log",
  {
    requestId: text("request_id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => authOrganization.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    surface: text("surface").$type<AssistantLogSurface>().notNull(),
    /** The draft an app draft chat edits; null for Published and embedded chats. */
    draftId: text("draft_id"),
    /** Not a foreign key: history outlives the thread. */
    threadId: text("thread_id"),
    actorKind: text("actor_kind").$type<"member" | "end-user">().notNull(),
    /** The member's user ID, or the credential an end user's token acted under. */
    actorId: text("actor_id").notNull(),
    /** The ledger's pseudonym (`usageSubjectHash`), never the end user's subject. */
    endUserSubjectHash: text("end_user_subject_hash"),
    tenantId: text("tenant_id"),
    model: text("model"),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
    cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
    modelRequests: integer("model_requests").notNull().default(0),
    toolCalls: jsonb("tool_calls").$type<AssistantToolCall[]>().notNull().default([]),
    status: integer("status").notNull(),
    outcome: text("outcome").$type<AssistantLogOutcome>().notNull(),
    errorCode: text("error_code"),
    durationMs: integer("duration_ms").notNull(),
    startedAt: timestamp("started_at", { mode: "date", withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { mode: "date", withTimezone: true }),
  },
  (table) => [
    index("assistant_request_log_project_started_idx").on(table.projectId, table.startedAt),
    index("assistant_request_log_project_surface_started_idx").on(
      table.projectId,
      table.surface,
      table.startedAt,
    ),
  ],
);

/**
 * Durable billing evidence for confirmed successful dataset executions.
 * Tenant identifiers are snapshots, not foreign keys: deleting a project or
 * draft must not erase previously recorded usage. No query or credential
 * contents enter this ledger. Request ID is the replay/idempotency key.
 * Kept thirteen months by the data-retention job.
 */
export const usageMeterEvents = pgTable(
  "usage_meter_event",
  {
    requestId: text("request_id").primaryKey(),
    traceId: text("trace_id").notNull(),
    organizationId: text("organization_id").notNull(),
    // Billing snapshot: retained after project deletion; deliberately no FK.
    projectId: text("project_id").notNull(),
    transport: text("transport", { enum: ["rest", "mcp"] }).notNull(),
    completedAt: tz("completed_at").notNull(),
    /** The tenant key the execution was scoped to; null for an unscoped call. */
    tenantKey: text("tenant_key"),
    /**
     * Pseudonymous end user: a digest of the customer's subject, scoped
     * to project and tenant, never the subject itself. Null for members,
     * sessions and API keys acting for no end user.
     */
    subjectHash: text("subject_hash"),
  },
  (table) => [
    index("usage_meter_event_org_completed_idx").on(table.organizationId, table.completedAt),
    index("usage_meter_event_org_tenant_completed_idx").on(
      table.organizationId,
      table.projectId,
      table.tenantKey,
      table.completedAt,
    ),
  ],
);

/**
 * AI credit ledger: one row per model response of an app or embedded
 * chat, with what it cost hypequery at the provider. Organization and project
 * IDs are snapshots without foreign keys, like `usage_meter_event`, so cost
 * outlives the resources it names. It holds token counts and cost only: no
 * prompt, reply, member or end user. The provider's message ID is the
 * idempotency key.
 */
export const assistantCreditEvents = pgTable(
  "assistant_credit_event",
  {
    responseId: text("response_id").primaryKey(),
    organizationId: text("organization_id").notNull(),
    projectId: text("project_id"),
    surface: text("surface", { enum: ["draft", "published", "embed"] }).notNull(),
    /** A chat reply, or a summary that replaces older turns. */
    operation: text("operation", { enum: ["reply", "compaction"] }).notNull(),
    /** The embedded chat's tenant; null for the app's own chats. */
    tenantKey: text("tenant_key"),
    /** The model the request named; a fallback's iterations are priced at their own model. */
    model: text("model").notNull(),
    inputTokens: bigint("input_tokens", { mode: "number" }).notNull(),
    cacheWrite5mTokens: bigint("cache_write_5m_tokens", { mode: "number" }).notNull(),
    cacheWrite1hTokens: bigint("cache_write_1h_tokens", { mode: "number" }).notNull(),
    cacheReadTokens: bigint("cache_read_tokens", { mode: "number" }).notNull(),
    outputTokens: bigint("output_tokens", { mode: "number" }).notNull(),
    /** Provider cost in integer micro-dollars (lib/billing/ai-credit.ts). */
    costMicros: bigint("cost_micros", { mode: "number" }).notNull(),
    /** `PRICES_AS_OF` of the price table the cost was computed with. */
    pricesAsOf: text("prices_as_of").notNull(),
    /** Some tokens came from a model missing from the price table. */
    estimated: boolean("estimated").notNull().default(false),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("assistant_credit_event_org_created_idx").on(table.organizationId, table.createdAt),
  ],
);

/**
 * An organisation's billable executions per UTC calendar month: a
 * counter kept in step with `usage_meter_event`, incremented in the same
 * statement that inserts a ledger row and only when that row is new, so it
 * never counts a duplicate delivery. The gateway reads it to warn past the
 * plan's allowance and refuse at its cap without counting the ledger on every
 * request. The ledger stays the billing source of truth
 * (`billableUsageTotal`); this row can be rebuilt from it.
 *
 * `overage_executions` counts executions served past the allowance in effect
 * when each was served (`included_executions`, the latest one), for overage
 * billing. Like the ledger, the organisation id is a snapshot without
 * a foreign key, so usage outlives the organisation.
 */
export const organizationExecutionMonths = pgTable(
  "organization_execution_month",
  {
    organizationId: text("organization_id").notNull(),
    /** The month's first day, UTC. */
    month: date("month", { mode: "string" }).notNull(),
    executions: bigint("executions", { mode: "number" }).notNull().default(0),
    overageExecutions: bigint("overage_executions", { mode: "number" }).notNull().default(0),
    /** The paid plan's monthly `executions` at the latest count; null when unmetered (trial). */
    includedExecutions: bigint("included_executions", { mode: "number" }),
    updatedAt: timestamp("updated_at", { mode: "date", withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.organizationId, table.month] })],
);

/**
 * Organization audit log: publishes, rollbacks, member and role
 * changes, credential changes and billing changes. Project, user and
 * credential ids are snapshots without foreign keys, so history outlives the
 * rows it names; deleting the organization removes it, and the data-retention
 * job keeps thirteen months. Metadata never holds key material or
 * query contents (see lib/audit/events.ts).
 */
export const auditEvents = pgTable(
  "audit_event",
  {
    id: uuidPk(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => authOrganization.id, { onDelete: "cascade" }),
    projectId: text("project_id"),
    actorType: text("actor_type").$type<AuditActorType>().notNull(),
    actorUserId: text("actor_user_id"),
    actorCredentialId: text("actor_credential_id"),
    action: text("action").$type<AuditAction>().notNull(),
    targetType: text("target_type").notNull(),
    targetId: text("target_id"),
    metadata: jsonb("metadata_json").$type<AuditMetadata>().notNull().default({}),
    createdAt: createdAt(),
  },
  (table) => [
    index("audit_event_organization_created_idx").on(
      table.organizationId,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    check("audit_event_actor_type_check", sql`${table.actorType} IN ('user', 'api_key', 'system')`),
  ],
);

export const encryptedSecrets = pgTable(
  "encrypted_secret",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => authOrganization.id, { onDelete: "cascade" }),
    purpose: text("purpose").notNull(),
    /** Exact AAD/KMS context; null retains the legacy target-derived binding. */
    encryptionContext: text("encryption_context"),
    keyProvider: text("key_provider").notNull().default("local-aes-gcm"),
    keyReference: text("key_reference"),
    encryptedDataKey: text("encrypted_data_key"),
    keyVersion: integer("key_version"),
    /** KMS encryption context shape (`execution-contract/kms`); null is legacy version 1. */
    kmsContextVersion: integer("kms_context_version"),
    iv: text("iv").notNull(),
    ciphertext: text("ciphertext").notNull(),
    authTag: text("auth_tag").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("encrypted_secret_organization_id_idx").on(table.organizationId),
    check(
      "encrypted_secret_kms_context_version_check",
      sql`${table.kmsContextVersion} IS NULL OR ${table.kmsContextVersion} IN (1, 2)`,
    ),
  ],
);

/** ClickHouse connection metadata. Passwords live only in encryptedSecrets. */
export const clickHouseConnections = pgTable(
  "clickhouse_connection",
  {
    id: uuidPk(),
    projectId: projectRef(() => projects.id),
    host: text("host").notNull(),
    /** The default database: bare dataset sources read it (decision 0018). */
    database: text("database").notNull(),
    /**
     * Every database the app may discover and draft from, the default included.
     * Empty means just `database`; read it through `allowedDatabases()`.
     */
    databases: text("databases")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    username: text("username").notNull(),
    credentialsSecretId: text("credentials_secret_id")
      .notNull()
      .references(() => encryptedSecrets.id),
    /**
     * Decision 0023: `customer` is a server the customer runs; `upload` is the
     * project's reader on the hosted upload store, saved when its first file
     * loads. An upload connection's host, database and user are the app's.
     */
    origin: text("origin").$type<ClickHouseConnectionOrigin>().notNull().default("customer"),
    /**
     * An Owner or Admin agreed that checks may run on this readonly = 1 user
     * although its profile sets no limits: who, when, and which connection
     * (`unboundedChecksIdentity`). Saving new credentials clears it.
     */
    unboundedChecksConsent: jsonb("unbounded_checks_consent").$type<UnboundedChecksConsent>(),
    /** When the setup chat asked about it, so it asks once. */
    unboundedChecksAskedAt: tz("unbounded_checks_asked_at"),
    /**
     * How long one query may run, in seconds, from 30 to 300. Null is
     * the default (30 s: ClickHouse stops at 25 s inside the executor's 30 s
     * deadline). Saving new credentials keeps it.
     */
    maxQuerySeconds: integer("max_query_seconds"),
    verifiedAt: tz("verified_at").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("clickhouse_connection_project_id_uidx").on(table.projectId),
    uniqueIndex("clickhouse_connection_credentials_secret_id_uidx").on(table.credentialsSecretId),
    check("clickhouse_connection_origin_check", sql`${table.origin} IN ('customer', 'upload')`),
    check(
      "clickhouse_connection_max_query_seconds_check",
      sql`${table.maxQuerySeconds} IS NULL OR (${table.maxQuerySeconds} >= 30 AND ${table.maxQuerySeconds} <= 300)`,
    ),
  ],
);

export type ClickHouseConnectionOrigin = "customer" | "upload";

export type UnboundedChecksConsent = {
  readonly userId: string;
  readonly at: string;
  /** host, username and credential secret the consent was given for. */
  readonly identity: string;
};

/**
 * Decision 0023: the hosted ClickHouse services uploaded CSVs load into. A
 * new project goes to an `open` store with headroom; adding a row
 * (`scripts/upload-store-add.mjs`) adds capacity with no code change. Only the
 * ingest worker holds a store's admin credential, keyed by `id`.
 */
export const uploadStores = pgTable(
  "upload_store",
  {
    /** Stable key, also the ingest worker's credential key (for example `aws-eu-west-1-a`). */
    id: text("id").primaryKey(),
    /** The HTTPS endpoint readers are saved with (`https://….clickhouse.cloud:8443`). */
    host: text("host").notNull(),
    region: text("region").notNull(),
    status: text("status").$type<"open" | "full" | "retired">().notNull().default("open"),
    maxDatabases: integer("max_databases").notNull().default(1000),
    maxTables: integer("max_tables").notNull().default(5000),
    maxBytes: bigint("max_bytes", { mode: "number" }).notNull(),
    /** The ingest worker's last capacity reading. */
    databaseCount: integer("database_count").notNull().default(0),
    tableCount: integer("table_count").notNull().default(0),
    bytesUsed: bigint("bytes_used", { mode: "number" }).notNull().default(0),
    capacityCheckedAt: tz("capacity_checked_at"),
    createdAt: createdAt(),
  },
  (table) => [
    check("upload_store_status_check", sql`${table.status} IN ('open', 'full', 'retired')`),
  ],
);

/**
 * Decision 0023: one uploaded file, or one drop, as a job for the ingest
 * worker. Rows outlive their project and organisation on purpose (no foreign
 * key to either): a drop job must still run after the project row is gone.
 *
 * - `load`: `awaiting_upload` → (browser POSTs to S3) `queued` → `loading` →
 *   `loaded` | `failed`; deleting a loaded table moves it to `dropping` →
 *   `dropped`.
 * - `load_into`: the same states, for a file appended to the table
 *   of an earlier `load` (`target_upload_id`) or replacing its rows. It never
 *   holds a table name: the target row keeps owning the table.
 * - `drop_project`: `dropping` → `dropped`; drops the project's database
 *   and reader, and marks every other row of the project `dropped`.
 */
export const csvUploads = pgTable(
  "csv_upload",
  {
    id: uuidPk(),
    organizationId: text("organization_id").notNull(),
    projectId: text("project_id").notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => uploadStores.id),
    kind: text("kind").$type<CsvUploadKind>().notNull().default("load"),
    status: text("status").$type<CsvUploadStatus>().notNull(),
    filename: text("filename"),
    format: text("format").$type<"CSV" | "TSV">(),
    sizeBytes: bigint("size_bytes", { mode: "number" }),
    /** The S3 key the presigned POST fixed; null once the object is deleted. */
    objectKey: text("object_key"),
    /** Load every column as text: the retry after a value didn't fit its type. */
    asText: boolean("as_text").notNull().default(false),
    /**
     * `new` creates a table; `append` adds this file's rows to the table of
     * `target_upload_id` and `replace` swaps that table's rows for this
     * file's. The target row keeps owning the table: deleting an append or
     * replace row never drops it.
     */
    mode: text("mode").$type<CsvUploadMode>().notNull().default("new"),
    /** For `append` and `replace`: the `new` row whose table this file loads into. */
    targetUploadId: text("target_upload_id"),
    /**
     * On a `new` row: the append or replace job rewriting its table. Held
     * while that job is queued or loading, so two appends can't each copy the
     * table and lose the other's rows, and a retry after the swap still finds
     * the table as it left it.
     */
    tableLockOwner: text("table_lock_owner"),
    /**
     * Assigned by the worker before `CREATE`, so a retry reuses it. Always
     * null on an append or replace row (`csv_upload_mode_check`): its table is
     * its target's, and a worker from before append and replace would rebuild or drop a
     * table named here.
     */
    tableName: text("table_name"),
    /** The mapping's columns: name, type, source header, why kept as text. */
    columns: jsonb("columns").$type<CsvUploadColumnSummary[]>(),
    rowCount: bigint("row_count", { mode: "number" }),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    /**
     * The project's reader password, as `sha256(password || salt)` hex and its
     * salt, for `CREATE USER … IDENTIFIED WITH sha256_hash`. The plaintext is
     * sealed in `reader_secret_id` and only the executor decrypts it.
     */
    readerPasswordSha256: text("reader_password_sha256"),
    readerPasswordSalt: text("reader_password_salt"),
    readerSecretId: text("reader_secret_id").references(() => encryptedSecrets.id, {
      onDelete: "set null",
    }),
    attempts: integer("attempts").notNull().default(0),
    leaseOwner: text("lease_owner"),
    leaseExpiresAt: tz("lease_expires_at"),
    nextAttemptAt: tz("next_attempt_at").notNull().defaultNow(),
    /** When the web tier saved the connection or rescanned for this load. */
    connectionSyncedAt: tz("connection_synced_at"),
    createdByUserId: text("created_by_user_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    loadedAt: tz("loaded_at"),
  },
  (table) => [
    index("csv_upload_project_created_idx").on(table.projectId, table.createdAt.desc()),
    index("csv_upload_organization_created_idx").on(table.organizationId, table.createdAt),
    index("csv_upload_pending_idx").on(table.status, table.nextAttemptAt),
    check("csv_upload_kind_check", sql`${table.kind} IN ('load', 'load_into', 'drop_project')`),
    // An append or replace is its own kind and never holds a table name. An
    // ingest worker from before append and replace leases only queued 'load' rows, and
    // rebuilds or drops whatever table a row names: it must find neither.
    check(
      "csv_upload_mode_check",
      sql`(${table.mode} = 'new' AND ${table.targetUploadId} IS NULL AND ${table.kind} <> 'load_into') OR (${table.mode} IN ('append', 'replace') AND ${table.targetUploadId} IS NOT NULL AND ${table.kind} = 'load_into' AND ${table.tableName} IS NULL)`,
    ),
    index("csv_upload_target_idx").on(table.targetUploadId),
    check(
      "csv_upload_status_check",
      sql`${table.status} IN ('awaiting_upload', 'queued', 'loading', 'loaded', 'failed', 'dropping', 'dropped')`,
    ),
    check(
      "csv_upload_format_check",
      sql`${table.format} IS NULL OR ${table.format} IN ('CSV', 'TSV')`,
    ),
  ],
);

/**
 * `load` makes a table from a file; `load_into` appends a file to a table an
 * earlier `load` made, or replaces its rows; `drop_project` drops everything.
 */
export type CsvUploadKind = "load" | "load_into" | "drop_project";
export type CsvUploadMode = "new" | "append" | "replace";
export type CsvUploadStatus =
  "awaiting_upload" | "queued" | "loading" | "loaded" | "failed" | "dropping" | "dropped";
export type CsvUploadColumnSummary = {
  readonly name: string;
  readonly source: string;
  readonly type: string;
  readonly asText: boolean;
  readonly textReason?: string;
};

/**
 * A one-time link to the dashboard's connection form, handed out by the
 * connector so a member connects ClickHouse from Claude without the password
 * passing through the model (decision 0020). Only the token's SHA-256
 * is stored; it opens for the member who asked, once, before it expires.
 */
export const connectionLinks = pgTable(
  "connection_link",
  {
    tokenHash: text("token_hash").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => authOrganization.id, { onDelete: "cascade" }),
    projectId: projectRef(() => projects.id),
    userId: userRef("user_id", "cascade"),
    createdAt: createdAt(),
    expiresAt: tz("expires_at").notNull(),
    usedAt: tz("used_at"),
  },
  (table) => [index("connection_link_project_idx").on(table.projectId)],
);

/**
 * Content-addressed, protocol-validated bundle metadata. No project key, so
 * deleting a project leaves its bundles; the data-retention job removes any
 * no release or operation references.
 */
export const deploymentBundles = pgTable("deployment_bundle", {
  identity: text("identity").primaryKey(),
  manifest: jsonb("manifest_json").$type<ProtocolDeploymentBundleManifest>().notNull(),
  contract: jsonb("contract_json").$type<ProtocolDeploymentContractAnyVersion>().notNull(),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
});

/** Closed bundle bytes. Base64 is portable through Neon's HTTP transport. */
export const deploymentBundleFiles = pgTable(
  "deployment_bundle_file",
  {
    bundleIdentity: text("bundle_identity")
      .notNull()
      .references(() => deploymentBundles.identity, { onDelete: "cascade" }),
    path: text("path").notNull(),
    sha256: text("sha256").notNull(),
    byteLength: integer("byte_length").notNull(),
    contentsBase64: text("contents_base64").notNull(),
  },
  (table) => [primaryKey({ columns: [table.bundleIdentity, table.path] })],
);

/** Immutable release envelope, bound to exactly one app project. */
export const deploymentReleases = pgTable(
  "deployment_release",
  {
    identity: text("identity").primaryKey(),
    bundleIdentity: text("bundle_identity")
      .notNull()
      .references(() => deploymentBundles.identity),
    projectId: projectRef(() => projects.id),
    envelope: jsonb("envelope_json").$type<ProtocolDeploymentReleaseEnvelope>().notNull(),
    canonical: text("canonical_json").notNull(),
    createdByUserId: userRef("created_by_user_id"),
    createdByCredentialId: text("created_by_credential_id").references(
      () => deploymentCredentials.id,
      { onDelete: "set null" },
    ),
    /** Provenance only: 'chat' releases are authored in the app AI chat. */
    source: text("source").$type<"code" | "chat">().notNull().default("code"),
    draftId: text("draft_id"),
    createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
  },
  (table) => [
    index("deployment_release_project_id_idx").on(table.projectId),
    index("deployment_release_bundle_identity_idx").on(table.bundleIdentity),
    check("deployment_release_source_check", sql`${table.source} IN ('code', 'chat')`),
  ],
);

/**
 * The app's number checks on a code-authored draft release. Keyed by the
 * immutable release, so a new upload to the draft is checked again.
 */
export const codeDraftChecks = pgTable(
  "code_draft_check",
  {
    releaseIdentity: text("release_identity")
      .primaryKey()
      .references(() => deploymentReleases.identity, { onDelete: "cascade" }),
    projectId: projectRef(() => projects.id),
    report: jsonb("report_json").$type<CodeDraftCheckReport>().notNull(),
    checkedAt: tz("checked_at").notNull().defaultNow(),
  },
  (table) => [index("code_draft_check_project_id_idx").on(table.projectId)],
);

/**
 * Named pointer to an immutable draft release, with the activation it was based on.
 */
export const deploymentDrafts = pgTable(
  "deployment_draft",
  {
    id: text("id").primaryKey(),
    projectId: projectRef(() => projects.id),
    name: text("name").notNull(),
    source: text("source").$type<"code" | "chat">().notNull(),
    // NO ACTION: releases are only removed with the project, drafts first.
    baseRevision: text("base_revision"),
    latestReleaseIdentity: text("latest_release_identity").references(
      () => deploymentReleases.identity,
    ),
    createdByUserId: userRef("created_by_user_id"),
    createdAt: createdAt(),
    archivedAt: tz("archived_at"),
    updatedAt: updatedAt(),
    /** Created implicitly on first load, not by "New draft"; at most one live per user. */
    autoCreated: boolean("auto_created").notNull().default(false),
  },
  (table) => [
    uniqueIndex("deployment_draft_project_name_uidx").on(table.projectId, table.name),
    // Concurrent first loads race to create a working copy; the loser reads the winner's.
    uniqueIndex("deployment_draft_auto_created_uidx")
      .on(table.projectId, table.createdByUserId)
      .where(sql`${table.autoCreated} AND ${table.archivedAt} IS NULL`),
    index("deployment_draft_project_id_idx").on(table.projectId),
    check("deployment_draft_source_check", sql`${table.source} IN ('code', 'chat')`),
  ],
);

/** One mutable chat working copy per named draft. */
export const semanticDrafts = pgTable(
  "semantic_draft",
  {
    projectId: projectRef(() => projects.id),
    contract: jsonb("contract_json").$type<ProtocolDeploymentContractAnyVersion>().notNull(),
    schema: jsonb("schema_json").$type<DiscoveredSchema>().notNull(),
    /** What the business is, as learned in the chat: context for later AI analysts. */
    setupAnswers: jsonb("setup_answers_json").$type<SetupAnswers>(),
    businessProfile: jsonb("business_profile_json").$type<BusinessProfile>().notNull().default({}),
    /** Durable onboarding decisions, rejections and assumptions; never subject to memory pruning. */
    onboardingResolutions: jsonb("onboarding_resolutions_json")
      .$type<OnboardingResolution[]>()
      .notNull()
      .default([]),
    onboardingEntryIds: jsonb("onboarding_entry_ids_json").$type<string[]>().notNull().default([]),
    updatedByUserId: text("updated_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    archivedAt: tz("archived_at"),
    deploymentDraftId: text("deployment_draft_id")
      .primaryKey()
      .references(() => deploymentDrafts.id, { onDelete: "cascade" }),
    createdByUserId: userRef("created_by_user_id"),
    revision: integer("revision").notNull().default(1),
  },
  // Reads, writes and reset all filter by project now that the key is the draft.
  (table) => [index("semantic_draft_project_idx").on(table.projectId)],
);

/** Per-organization daily AI chat usage, the spend cap's counter (UTC days). */
export const semanticChatUsage = pgTable(
  "semantic_chat_usage",
  {
    organizationId: text("organization_id")
      .notNull()
      .references(() => authOrganization.id, { onDelete: "cascade" }),
    day: date("day", { mode: "string" }).notNull(),
    requests: integer("requests").notNull().default(0),
    tokens: bigint("tokens", { mode: "number" }).notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.organizationId, table.day] })],
);

/**
 * An app assistant conversation, private to the member who had it: a
 * Published chat listed in the Chats sidebar, or the one chat a member has in
 * a draft. `messages` is what the model is sent (it starts with a compaction
 * block once compacted); `turns` is what the member sees, kept whole.
 * Deleted 90 days after the last activity (decision 0014 §5).
 */
export const assistantThreads = pgTable(
  "assistant_thread",
  {
    id: uuidPk(),
    projectId: projectRef(() => projects.id),
    userId: userRef("user_id", "cascade"),
    kind: text("kind").$type<"published" | "draft">().notNull(),
    /** The draft a draft chat belongs to; the chat goes with it. */
    draftId: text("draft_id").references(() => deploymentDrafts.id, { onDelete: "cascade" }),
    /** The draft a Published chat handed its change to, shown as a tag. */
    handoffDraftId: text("handoff_draft_id").references(() => deploymentDrafts.id, {
      onDelete: "set null",
    }),
    title: text("title").notNull(),
    messages: jsonb("messages_json").$type<unknown[]>().notNull().default([]),
    turns: jsonb("turns_json").$type<unknown[]>().notNull().default([]),
    /** Tokens the last request held in context, for the context meter. */
    contextTokens: integer("context_tokens").notNull().default(0),
    compactions: integer("compactions").notNull().default(0),
    /** Set while a turn or compaction runs, so a second one is refused before any model call. */
    turnStartedAt: tz("turn_started_at"),
    lastActivityAt: tz("last_activity_at").notNull().defaultNow(),
    /** When the member pinned this chat to the top of their list; null when not pinned. */
    pinnedAt: tz("pinned_at"),
    createdAt: createdAt(),
  },
  (table) => [
    index("assistant_thread_owner_idx").on(
      table.projectId,
      table.userId,
      table.kind,
      table.lastActivityAt,
    ),
    uniqueIndex("assistant_thread_draft_user_uidx")
      .on(table.draftId, table.userId)
      .where(sql`${table.kind} = 'draft'`),
    check("assistant_thread_kind_check", sql`${table.kind} IN ('published', 'draft')`),
    check(
      "assistant_thread_draft_check",
      sql`(${table.kind} = 'draft') = (${table.draftId} IS NOT NULL)`,
    ),
  ],
);

/**
 * A metric an analyst asked the Production chat for that the model doesn't
 * have yet. The project's builders see the open ones in their Production chat
 * and start a draft from one or dismiss it.
 */
export const metricRequests = pgTable(
  "metric_request",
  {
    id: uuidPk(),
    projectId: projectRef(() => projects.id),
    requestedByUserId: text("requested_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    request: text("request").notNull(),
    /** The Published chat it was asked in. */
    threadId: text("thread_id").references(() => assistantThreads.id, { onDelete: "set null" }),
    /**
     * A correction sent to the team: the flagged answer's turn record,
     * by id (not a foreign key: the record goes with its owner's thread), and a
     * projected copy of it, the only way another member sees it. Only closed
     * requests from before 0103 have them: corrections are answer feedback now.
     */
    recordId: text("record_id"),
    trace: jsonb("trace_json").$type<Record<string, unknown>>(),
    createdAt: createdAt(),
    resolvedAt: tz("resolved_at"),
    resolution: text("resolution").$type<"drafted" | "dismissed">(),
    resolvedByUserId: text("resolved_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
  },
  (table) => [
    index("metric_request_open_idx").on(table.projectId, table.resolvedAt),
    check(
      "metric_request_resolution_check",
      sql`${table.resolution} IS NULL OR ${table.resolution} IN ('drafted', 'dismissed')`,
    ),
    check(
      "metric_request_resolved_check",
      sql`(${table.resolvedAt} IS NULL) = (${table.resolution} IS NULL)`,
    ),
  ],
);

export const deploymentOperationStatus = pgEnum("deployment_operation_status", [
  "uploading",
  "validating",
  "activating",
  "live",
  "failed",
]);

/**
 * Mutable submission lifecycle keyed by the protocol release identity. The
 * release row is created only after validation, so this table deliberately
 * does not reference deployment_release.
 */
export const deploymentOperations = pgTable(
  "deployment_operation",
  {
    releaseIdentity: text("release_identity").primaryKey(),
    bundleIdentity: text("bundle_identity").notNull(),
    projectId: projectRef(() => projects.id),
    createdByUserId: userRef("created_by_user_id"),
    createdByCredentialId: text("created_by_credential_id").references(
      () => deploymentCredentials.id,
      { onDelete: "set null" },
    ),
    status: deploymentOperationStatus("status").notNull().default("uploading"),
    attempt: integer("attempt").notNull().default(1),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    startedAt: tz("started_at").notNull().defaultNow(),
    updatedAt: updatedAt(),
    completedAt: tz("completed_at"),
  },
  (table) => [
    index("deployment_operation_project_started_idx").on(table.projectId, table.startedAt),
    index("deployment_operation_project_status_idx").on(table.projectId, table.status),
  ],
);

/** Append-only activation history with one successor per predecessor. */
export const deploymentActivations = pgTable(
  "deployment_activation",
  {
    revision: text("revision").primaryKey(),
    projectId: projectRef(() => projects.id),
    releaseIdentity: text("release_identity")
      .notNull()
      .references(() => deploymentReleases.identity),
    previousRevision: text("previous_revision"),
    previousReleaseIdentity: text("previous_release_identity"),
    activatedAt: tz("activated_at").notNull(),
    publishedVersion: integer("published_version"),
    action: text("action").$type<"publish" | "rollback">(),
    activatedByUserId: text("activated_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    activatedByCredentialId: text("activated_by_credential_id").references(
      () => deploymentCredentials.id,
      { onDelete: "set null" },
    ),
  },
  (table) => [
    unique("deployment_activation_predecessor_uidx")
      .on(table.projectId, table.previousRevision)
      .nullsNotDistinct(),
    index("deployment_activation_project_time_idx").on(table.projectId, table.activatedAt),
  ],
);

/** Immutable Published version; rollback adds an activation, not a new version. */
export const deploymentVersions = pgTable(
  "deployment_version",
  {
    projectId: projectRef(() => projects.id),
    number: integer("number").notNull(),
    releaseIdentity: text("release_identity")
      .notNull()
      .references(() => deploymentReleases.identity),
    firstActivationRevision: text("first_activation_revision")
      .notNull()
      .references(() => deploymentActivations.revision, { onDelete: "cascade" }),
    publishedAt: tz("published_at").notNull(),
    publishedByUserId: text("published_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    publishedByCredentialId: text("published_by_credential_id").references(
      () => deploymentCredentials.id,
      { onDelete: "set null" },
    ),
    source: text("source").$type<"code" | "chat">().notNull(),
    draftId: text("draft_id"),
    draftName: text("draft_name"),
    baseRevision: text("base_revision"),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.number] }),
    uniqueIndex("deployment_version_first_activation_uidx").on(table.firstActivationRevision),
    check("deployment_version_positive_check", sql`${table.number} > 0`),
  ],
);

export const projectRelations = relations(projects, ({ one, many }) => ({
  organization: one(authOrganization, {
    fields: [projects.organizationId],
    references: [authOrganization.id],
  }),
  clickHouseConnection: one(clickHouseConnections),
  credentials: many(deploymentCredentials),
  gatewayCredentials: many(gatewayCredentials),
  releases: many(deploymentReleases),
  operations: many(deploymentOperations),
  activations: many(deploymentActivations),
}));

export const deploymentCredentialRelations = relations(deploymentCredentials, ({ one, many }) => ({
  project: one(projects, {
    fields: [deploymentCredentials.projectId],
    references: [projects.id],
  }),
  releases: many(deploymentReleases),
  operations: many(deploymentOperations),
}));

export const deploymentOperationRelations = relations(deploymentOperations, ({ one }) => ({
  project: one(projects, {
    fields: [deploymentOperations.projectId],
    references: [projects.id],
  }),
  createdBy: one(user, {
    fields: [deploymentOperations.createdByUserId],
    references: [user.id],
  }),
  credential: one(deploymentCredentials, {
    fields: [deploymentOperations.createdByCredentialId],
    references: [deploymentCredentials.id],
  }),
}));

export const gatewayCredentialRelations = relations(gatewayCredentials, ({ one }) => ({
  project: one(projects, {
    fields: [gatewayCredentials.projectId],
    references: [projects.id],
  }),
  createdBy: one(user, {
    fields: [gatewayCredentials.createdByUserId],
    references: [user.id],
  }),
}));

export const encryptedSecretRelations = relations(encryptedSecrets, ({ one }) => ({
  organization: one(authOrganization, {
    fields: [encryptedSecrets.organizationId],
    references: [authOrganization.id],
  }),
  clickHouseConnection: one(clickHouseConnections),
}));

export const clickHouseConnectionRelations = relations(clickHouseConnections, ({ one }) => ({
  project: one(projects, {
    fields: [clickHouseConnections.projectId],
    references: [projects.id],
  }),
  credentialsSecret: one(encryptedSecrets, {
    fields: [clickHouseConnections.credentialsSecretId],
    references: [encryptedSecrets.id],
  }),
}));

export const deploymentBundleRelations = relations(deploymentBundles, ({ many }) => ({
  files: many(deploymentBundleFiles),
  releases: many(deploymentReleases),
}));

/** Controls only discovery example values sent to the model provider. */
export const assistantSamplePolicies = pgTable("assistant_sample_policy", {
  projectId: text("project_id")
    .primaryKey()
    .references(() => projects.id, { onDelete: "cascade" }),
  policy: jsonb("policy_json")
    .$type<import("@hypequery/onboard-engine/sample-policy").SamplePolicy>()
    .notNull(),
});

/** Explicit per-connection consent; the history reader stores only Q5-sanitized observations. */
export const onboardingQueryHistorySettings = pgTable("onboarding_query_history_setting", {
  projectId: text("project_id")
    .primaryKey()
    .references(() => projects.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").notNull().default(false),
  revision: integer("revision").notNull().default(1),
  connectionFingerprint: text("connection_fingerprint").notNull(),
  serviceAccounts: jsonb("service_accounts_json").$type<string[]>().notNull().default([]),
  updatedByUserId: text("updated_by_user_id").notNull(),
  updatedAt: updatedAt(),
});

/**
 * Immutable onboarding evidence; deleting a conversation never prunes this
 * ledger. Deleting the draft orphans it (nothing reads a ledger without its
 * draft; Published keeps `onboarding_ledger_release`), and the data-retention
 * job removes it.
 */
export const onboardingEntries = pgTable(
  "onboarding_entry",
  {
    projectId: projectRef(() => projects.id),
    id: text("id").notNull(),
    // No foreign key: evidence commits with the working copy, not the draft row.
    // Orphans are swept by scripts/cleanup-retention.mjs; project deletion cascades.
    draftId: text("draft_id").notNull(),
    entry: jsonb("entry_json").$type<OnboardingEntry>().notNull(),
  },
  (table) => [primaryKey({ columns: [table.projectId, table.draftId, table.id] })],
);

/** Frozen at activation, so an unpublished decision cannot leak into Published chat. */
export const onboardingLedgerReleases = pgTable(
  "onboarding_ledger_release",
  {
    projectId: projectRef(() => projects.id),
    releaseIdentity: text("release_identity")
      .notNull()
      .references(() => deploymentReleases.identity, { onDelete: "cascade" }),
    entries: jsonb("entries_json").$type<OnboardingEntry[]>().notNull(),
  },
  (table) => [primaryKey({ columns: [table.projectId, table.releaseIdentity] })],
);

/** Proposed document changes are separate from the immutable accepted evidence ledger. */
export const onboardingDocumentProposals = pgTable(
  "onboarding_document_proposal",
  {
    id: text("id").primaryKey(),
    projectId: projectRef(() => projects.id),
    draftId: text("draft_id")
      .notNull()
      .references(() => deploymentDrafts.id, { onDelete: "cascade" }),
    proposal: jsonb("proposal_json")
      .$type<import("@/lib/semantic-draft/documents/proposal").DocumentProposal>()
      .notNull(),
  },
  (table) => [index("onboarding_document_proposal_draft_idx").on(table.projectId, table.draftId)],
);

/** Current durable bounded onboarding run; no credentials, cookies or sessions. */
export const onboardingRuns = pgTable(
  "onboarding_run",
  {
    projectId: projectRef(() => projects.id),
    draftId: text("draft_id")
      .notNull()
      .references(() => deploymentDrafts.id, { onDelete: "cascade" }),
    state: jsonb("state_json")
      .$type<import("@/lib/semantic-draft/runs/run-state").RunState>()
      .notNull(),
  },
  (table) => [primaryKey({ columns: [table.projectId, table.draftId] })],
);
