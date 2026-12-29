/**
 * The organization audit log's vocabulary. Events record who changed
 * what an Admin answers for: publishing and rollback, members and roles,
 * credentials, and billing. They never carry key material, tokens, or query
 * contents.
 */
export const AUDIT_ACTIONS = [
  "release.published",
  "release.rolled_back",
  "member.invited",
  "member.invitation_canceled",
  "member.joined",
  "member.role_changed",
  "member.removed",
  "member.left",
  /** The organisation's name or slug changed (dashboard or `organization.update`). */
  "organization.updated",
  "api_key.created",
  "api_key.revoked",
  /** A tenant's user signed in to MCP through the customer's provider. */
  "tenant_mcp.grant_created",
  /** Tenant MCP access ended by an Admin, a tenant change, or the provider. */
  "tenant_mcp.grant_revoked",
  /** A member confirmed a dataset with a customer column is the same for every customer. */
  "dataset.shared_confirmed",
  /** The ClickHouse connection was saved (host, database and user; never the password). */
  "connection.saved",
  /** Decision 0023: the project switched between uploaded files and its own ClickHouse. */
  "connection.switched",
  /** How long one query may run on the connection changed (Settings › Connection). */
  "connection.query_time_changed",
  /** How long the project's dashboard tiles keep their results changed (Settings › Dashboards). */
  "dashboards.cache_changed",
  /** A group of members was made, renamed or deleted, or a member put in or taken out. */
  "member_group.created",
  "member_group.renamed",
  "member_group.deleted",
  "member_group.member_added",
  "member_group.member_removed",
  /** A dashboard tag was limited to a group, or a group lost it (the tag stays limited). */
  "dashboard_tag.granted",
  "dashboard_tag.grant_revoked",
  /** An Owner or Admin opened a limited tag to everyone again. */
  "dashboard_tag.unrestricted",
  "dashboard_tag.renamed",
  "dashboard_tag.deleted",
  /** A limited tag was put on a dashboard, or taken off it, which changes who sees it. */
  "dashboard.restricted_tag_added",
  "dashboard.restricted_tag_removed",
  /** A dataset was limited to a group, or a group lost it (the dataset stays limited). */
  "dataset.limit_granted",
  "dataset.limit_grant_revoked",
  /** An Owner or Admin opened a limited dataset to everyone in the project again. */
  "dataset.limit_removed",
  /** An Admin changed a project's per-customer rate or daily query limit. */
  "customer_access.tenant_limits_changed",
  /**
   * Security assessment 2026-12: the project's JWT issuer was saved or replaced
   * (issuer, audience, JWKS URL and claim names; nothing secret). Trusting an
   * issuer lets its key holder sign in as any tenant.
   */
  "customer_access.jwt_issuer_saved",
  /** The project's JWT issuer was removed (its issuer and JWKS URL). */
  "customer_access.jwt_issuer_removed",
  /** How the app identifies its customers' users changed (jwt, minted, backend, internal). */
  "customer_access.mode_changed",
  /** A managed signing key for agent tokens was created or revoked (never its private key). */
  "signing_key.created",
  "signing_key.revoked",
  /** Decision 0022: a member's first query across every customer that day (the app's chat, dashboards, connector). */
  "data.read_all_customers",
  /** An Admin listed, changed or unlisted the company in the hypequery app. */
  "customer_app.listing_changed",
  /** Recorded by the Stripe webhook when the plan or the subscription changes. */
  "billing.plan_changed",
  "billing.subscription_changed",
  /** Decision 0023: a member started uploading a file (name and size; never contents). */
  "upload.created",
  /** A file loaded into the hosted upload store, and the table it became. */
  "upload.loaded",
  /** A member asked to load a failed file again with every column as text. */
  "upload.retried",
  /** A member deleted an uploaded file and its table. */
  "upload.deleted",
  /** Item 22: an Owner or Admin let checks run on a ClickHouse user whose profile sets no limits. */
  "connection.unbounded_checks_allowed",
  /** A project's uploaded data was queued for dropping (project or organisation deleted). */
  "upload.project_dropped",
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/**
 * `user` acted in an app session (or through their own CLI sign-in, management
 * token or connector grant, named by `credentialId` and `metadata.via`);
 * `api_key` is an Admin-issued key such as a CI deploy key, recorded with the
 * user who issued it; `system` has no person behind it.
 */
export const AUDIT_ACTOR_TYPES = ["user", "api_key", "system"] as const;
export type AuditActorType = (typeof AUDIT_ACTOR_TYPES)[number];

export type AuditMetadataValue = string | number | boolean | null | readonly (string | number)[];
export type AuditMetadata = Readonly<Record<string, AuditMetadataValue>>;

export type AuditActor = {
  readonly type: AuditActorType;
  readonly userId?: string | null;
  readonly credentialId?: string | null;
};

export const SYSTEM_ACTOR: AuditActor = Object.freeze({ type: "system" });

/**
 * A member. `credentialId` names the management token or connector grant they
 * acted through; a browser session has none.
 */
export function userActor(userId: string, credentialId?: string | null): AuditActor {
  return Object.freeze(
    credentialId ? { type: "user", userId, credentialId } : { type: "user", userId },
  );
}

/** A key acting for itself, recorded with the user who issued it. */
export function apiKeyActor(credentialId: string, issuedByUserId?: string | null): AuditActor {
  return Object.freeze({ type: "api_key", credentialId, userId: issuedByUserId ?? null });
}

const MAX_KEYS = 24;
const MAX_STRING = 200;
const MAX_ARRAY = 32;
/**
 * Keys whose values could be secrets are dropped whatever they hold. A key's
 * displayed prefix (`tokenPrefix`) is public by design and stays.
 */
const SECRET_KEY = /token|secret|password|hash|credential_?value|private|authorization|cookie/i;
const PUBLIC_KEY = /^tokenPrefix$/;
const KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,47}$/;

/** At most MAX_STRING characters, cut on a whole character (never half a surrogate pair). */
function clip(value: string) {
  const characters = [...value];
  return characters.length > MAX_STRING
    ? `${characters.slice(0, MAX_STRING - 1).join("")}…`
    : value;
}

/** Kept first, so the key cap never drops who acted and how. */
const FIRST_KEYS = ["via", "credentialId"] as const;

function sanitizeValue(value: unknown): AuditMetadataValue | undefined {
  if (value === null) return null;
  if (typeof value === "string") return clip(value);
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (Array.isArray(value)) {
    const items = value
      .filter((item): item is string | number =>
        typeof item === "string" ? true : typeof item === "number" && Number.isFinite(item),
      )
      .slice(0, MAX_ARRAY)
      .map((item) => (typeof item === "string" ? clip(item) : item));
    return Object.freeze(items);
  }
  return undefined;
}

/**
 * Keeps flat, small, non-secret metadata. Nested objects, secret-looking keys,
 * and anything that isn't a primitive or a list of primitives are dropped, so a
 * caller passing a whole credential row can't leak its hash.
 */
export function sanitizeAuditMetadata(input: Record<string, unknown> | undefined): AuditMetadata {
  const output: Record<string, AuditMetadataValue> = {};
  if (!input) return Object.freeze(output);
  const entries = [
    ...FIRST_KEYS.filter((key) => key in input).map((key) => [key, input[key]] as const),
    ...Object.entries(input).filter(([key]) => !(FIRST_KEYS as readonly string[]).includes(key)),
  ];
  for (const [key, value] of entries) {
    if (Object.keys(output).length >= MAX_KEYS) break;
    if (!KEY_PATTERN.test(key) || (SECRET_KEY.test(key) && !PUBLIC_KEY.test(key))) continue;
    const sanitized = sanitizeValue(value);
    if (sanitized !== undefined) output[key] = sanitized;
  }
  return Object.freeze(output);
}

export function isAuditAction(value: string): value is AuditAction {
  return (AUDIT_ACTIONS as readonly string[]).includes(value);
}

const ACTION_LABELS: Readonly<Record<AuditAction, string>> = {
  "release.published": "Published a version",
  "release.rolled_back": "Rolled back",
  "member.invited": "Invited a member",
  "member.invitation_canceled": "Canceled an invitation",
  "member.joined": "Joined the organization",
  "member.role_changed": "Changed a member's role",
  "member.removed": "Removed a member",
  "member.left": "Left the organization",
  "organization.updated": "Changed the organization's name or slug",
  "api_key.created": "Created a key",
  "api_key.revoked": "Revoked a key",
  "dataset.shared_confirmed": "Confirmed a dataset is shared",
  "customer_access.tenant_limits_changed": "Changed per-customer limits",
  "customer_access.jwt_issuer_saved": "Saved the identity provider (JWT issuer)",
  "customer_access.jwt_issuer_removed": "Removed the identity provider (JWT issuer)",
  "customer_access.mode_changed": "Changed how customers' users are identified",
  "customer_app.listing_changed": "Changed the hypequery app listing",
  "connection.saved": "Changed the ClickHouse connection",
  "connection.switched": "Switched between uploaded files and ClickHouse",
  "connection.query_time_changed": "Changed the maximum query time",
  "dashboards.cache_changed": "Changed how long dashboards keep results",
  "member_group.created": "Created a group",
  "member_group.renamed": "Renamed a group",
  "member_group.deleted": "Deleted a group",
  "member_group.member_added": "Added a member to a group",
  "member_group.member_removed": "Removed a member from a group",
  "dashboard_tag.granted": "Limited a dashboard tag to a group",
  "dashboard_tag.grant_revoked": "Took a dashboard tag away from a group",
  "dashboard_tag.unrestricted": "Opened a dashboard tag to everyone",
  "dashboard_tag.renamed": "Renamed a dashboard tag",
  "dashboard_tag.deleted": "Deleted a dashboard tag",
  "dashboard.restricted_tag_added": "Put a limited tag on a dashboard",
  "dashboard.restricted_tag_removed": "Took a limited tag off a dashboard",
  "dataset.limit_granted": "Limited a dataset to a group",
  "dataset.limit_grant_revoked": "Took a dataset away from a group",
  "dataset.limit_removed": "Opened a dataset to everyone",
  "data.read_all_customers": "Queried across every customer",
  "tenant_mcp.grant_created": "A customer's user connected MCP",
  "tenant_mcp.grant_revoked": "Ended customer MCP access",
  "signing_key.created": "Created a signing key",
  "signing_key.revoked": "Revoked a signing key",
  "billing.plan_changed": "Changed the plan",
  "billing.subscription_changed": "Changed the subscription",
  "upload.created": "Uploaded a file",
  "upload.loaded": "An uploaded file loaded",
  "upload.retried": "Retried an upload as text",
  "upload.deleted": "Deleted an uploaded file",
  "upload.project_dropped": "Deleted a project's uploaded data",
  "connection.unbounded_checks_allowed": "Allowed checks without ClickHouse limits",
};

export function auditActionLabel(action: string): string {
  return isAuditAction(action) ? ACTION_LABELS[action] : action;
}
