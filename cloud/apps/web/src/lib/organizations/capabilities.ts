/**
 * The single place that maps organization roles to what they may do. Every
 * route and page asks `can(role, capability)` instead of checking role names,
 * so the role matrix (decision 0014 §4) changes here and nowhere else.
 */
export const CAPABILITIES = [
  /** See the data model, deployments, logs and API explorer. */
  "workspace:view",
  /** Submit, activate and roll back releases, and edit the data model. */
  "deployment:publish",
  /**
   * Ask Production's chat and keep dashboards: build your own, share them and
   * open the ones shared with you. Every role has it; editing the model and
   * draft chats stay with `deployment:publish`.
   */
  "chat:ask",
  /** Create and rename projects. */
  "project:create",
  /** Configure the ClickHouse connection. */
  "connection:manage",
  /** Create and revoke gateway and deployment credentials. */
  "credentials:manage",
  /**
   * Sign the CLI in, which issues it a short-lived deployment credential and,
   * when asked, a management token capped at the member's own role (0019 §3).
   */
  "cli:authorize",
  /** Approve an MCP client, which issues it a runtime credential (Admins only). */
  "mcp:connect",
  /**
   * Query a tenant-scoped dataset across every customer from the app's own chat,
   * dashboards and the member connector (decision 0022). Never reaches an
   * embed, an API key or the customer origin.
   */
  "data:all-customers",
  /** See request inputs in logs, which may contain customer data in filter values. */
  "logs:view-bodies",
  /**
   * See the ClickHouse SQL a query runs (decision 0031): physical tables,
   * columns, the tenant predicate and filter values. Editors only; never an
   * embed, an API key or an end user.
   */
  "query:view-sql",
  /** Members, invitations, the organization access policy and how long its history is kept. */
  "organization:manage",
  /** See embedded chat tenants and permission sets (decision 0015). */
  "embed:view",
  /** Register tenants and edit permission sets for embedded chat. */
  "embed:manage",
  /** Read the organization audit log: publishes, rollbacks, members, keys, billing. */
  "audit:read",
  /**
   * Report a problem with hypequery from an agent (decision 0019 §9).
   * Every role has it: a report reads nothing and changes nothing but itself.
   */
  "feedback:create",
  /** Start a subscription through Stripe Checkout and open the Customer Portal. */
  "billing:manage",
] as const;

export type Capability = (typeof CAPABILITIES)[number];

/** Better Auth role names. `member` is shown as Developer. */
export const ROLES = ["owner", "admin", "member", "analyst"] as const;
export type Role = (typeof ROLES)[number];

const ADMIN: ReadonlySet<Capability> = new Set(CAPABILITIES);

const DEVELOPER: ReadonlySet<Capability> = new Set<Capability>([
  "workspace:view",
  "deployment:publish",
  // CLI sign-in carries the member's own capabilities (0019 §3).
  "cli:authorize",
  "logs:view-bodies",
  "query:view-sql",
  "embed:view",
  "feedback:create",
  "data:all-customers",
  "chat:ask",
]);

/**
 * Production's chat and dashboards, nothing else: no data model, APIs, logs,
 * deployments or drafts. Approving an MCP client issues a credential whose
 * roles, scopes and tenants the approver chooses, so it is Admin-only, like
 * API keys.
 */
const ANALYST: ReadonlySet<Capability> = new Set<Capability>([
  "chat:ask",
  "feedback:create",
  // The company's own staff asking about its own data (decision 0022 §1).
  "data:all-customers",
]);

const ROLE_CAPABILITIES: Readonly<Record<Role, ReadonlySet<Capability>>> = {
  owner: ADMIN,
  admin: ADMIN,
  member: DEVELOPER,
  analyst: ANALYST,
};

function isRole(role: string): role is Role {
  return Object.hasOwn(ROLE_CAPABILITIES, role);
}

/** The roles that have a capability, for checks made in SQL. */
export function rolesWith(capability: Capability): readonly Role[] {
  return ROLES.filter((role) => ROLE_CAPABILITIES[role].has(capability));
}

/** Unknown or missing roles can do nothing. */
export function can(role: string | null | undefined, capability: Capability): boolean {
  if (!role || !isRole(role)) return false;
  return ROLE_CAPABILITIES[role].has(capability);
}

/** Sees the organisation's workspace in Settings: connection, projects and usage. Analysts don't. */
export function canViewWorkspace(role: string | null | undefined): boolean {
  return can(role, "workspace:view");
}

/** Changes the ClickHouse connection and uploads; others see a read-only summary. */
export function canManageConnection(role: string | null | undefined): boolean {
  return can(role, "connection:manage");
}

const ROLE_LABELS: Readonly<Record<Role, string>> = {
  owner: "Owner",
  admin: "Admin",
  member: "Developer",
  analyst: "Analyst",
};

export function roleLabel(role: string | null | undefined): string {
  return role && isRole(role) ? ROLE_LABELS[role] : (role ?? ROLE_LABELS.member);
}

const ROLE_DESCRIPTIONS: Readonly<Record<Role, string>> = {
  owner: "Full control, including ownership handover and every organisation setting.",
  admin: "Full product, customer, key, member and billing access, without ownership handover.",
  member: "Builds and publishes data models, views customers and usage, and uses the CLI.",
  analyst:
    "Uses production chat and dashboards, without access to projects, APIs or workspace settings.",
};

export function roleDescription(role: string | null | undefined): string {
  return role && isRole(role) ? ROLE_DESCRIPTIONS[role] : "Access is determined by this role.";
}

/** Analysts get Production's chat and dashboards (`chat:ask`). */
export const ANALYST_INVITES_ENABLED = true;

export function canInviteAsRole(role: string | null | undefined): boolean {
  if (role === "analyst") return ANALYST_INVITES_ENABLED;
  return role === "admin" || role === "member";
}

/** Role changes may also hand over ownership, which Better Auth limits to owners. */
export function canAssignRole(role: string | null | undefined): boolean {
  return role === "owner" || canInviteAsRole(role);
}

/** Roles offered in the invite picker, in display order. */
export const INVITABLE_ROLES: readonly Role[] = (["member", "admin", "analyst"] as const).filter(
  canInviteAsRole,
);
