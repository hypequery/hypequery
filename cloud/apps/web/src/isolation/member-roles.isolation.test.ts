import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Every member-facing route enforces the role capability table
 * (`lib/organizations/capabilities.ts`), against a real Postgres.
 *
 * Each (route, method) is called once per role by a seeded member of a
 * throwaway organisation. A role the table gives every capability the route
 * needs is allowed: anything but 401 or 403 (a 400, 404 or 409 from the
 * deliberately minimal input still proves the role check passed). Any other
 * role gets 403. Every route also answers 401 with no session, and a member of
 * another organisation never reaches this one's project.
 *
 * The expected capability for each route is written here from the table, not
 * read from the route. Where a route contradicts the table, the cell is an
 * `it.fails` naming the mismatch: fixing the route turns it red, so the marker
 * is removed with the fix.
 *
 * Out of scope (another suite covers them): gateway REST and MCP (API keys,
 * end-user tokens), the customer gateway, auth, cron, webhooks and the CLI
 * token exchange.
 */

const ORIGIN = "http://localhost:3000";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  getFullOrganization: vi.fn(),
}));

// The member a request acts as and the organisation it has selected travel in
// test-only headers, so every request is self-describing and React's
// per-request cache (keyed by headers) can't mix two callers up.
vi.mock("@/auth", () => ({
  auth: {
    api: { getSession: mocks.getSession, getFullOrganization: mocks.getFullOrganization },
  },
}));
// Billing must never reach Stripe: unconfigured billing answers 404 after the role check.
vi.mock("@/ee/billing/stripe-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/ee/billing/stripe-client")>()),
  stripeBilling: () => null,
}));
// Approving an MCP client registers a Better Auth resource; past the role check, stop there.
vi.mock("@/lib/mcp-oauth/provider-resource", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mcp-oauth/provider-resource")>()),
  ensureMcpOAuthResource: async () => false,
}));

import { db } from "@/db";
import { organization } from "@/db/schema";
import { createConnectionLink } from "@/lib/clickhouse/connection-links";
import { OPERATIONS } from "@/lib/operations/registry";
import { can, ROLES, type Capability, type Role } from "@/lib/organizations/capabilities";
import {
  addMember,
  purgeIsolationRows,
  seedOrganisation,
  seedUser,
  type SeededOrganisation,
} from "./fixtures";

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
type Handler = (request: Request, context: { params: Promise<unknown> }) => Promise<Response>;
type RouteModule = Partial<Record<Method, Handler>>;

/** Who a request acts as: a user, and the organisation selected in their session. */
type Caller = { readonly userId: string; readonly organizationId: string } | null;

interface RouteCase {
  /** The route as the app serves it, for test names and the report. */
  readonly route: string;
  readonly method: Method;
  /** Every capability the table requires; empty for "any member of the organisation". */
  readonly needs: readonly Capability[];
  readonly load: () => Promise<RouteModule>;
  readonly params?: (role: Role) => Record<string, unknown>;
  readonly body?: () => unknown;
  /** The route doesn't resolve an organisation, so "another organisation's member" doesn't apply. */
  readonly orgless?: true;
  /** Roles the route treats differently from the table. The cell is `it.fails`. */
  readonly mismatch?: { readonly roles: readonly Role[]; readonly note: string };
}

let acme: SeededOrganisation;
let globex: SeededOrganisation;
const members = {} as Record<Role, string>;
/** Each acme member's own one-time connection link (they are bound to their user). */
const connectionLinks = {} as Record<Role, string>;

const uuid = () => randomUUID();
const mcpResource = () =>
  `${ORIGIN}/api/gateway/${encodeURIComponent(acme.production.protocolName)}/mcp`;
const oauthQuery = () =>
  new URLSearchParams({
    client_id: "iso-member-roles",
    response_type: "code",
    resource: mcpResource(),
  }).toString();

function route(
  path: string,
  method: Method,
  needs: readonly Capability[],
  load: () => Promise<unknown>,
  extra: Omit<RouteCase, "route" | "method" | "needs" | "load"> = {},
): RouteCase {
  return { route: path, method, needs, load: load as () => Promise<RouteModule>, ...extra };
}

const draft = () => ({ draftId: uuid() });

// Findings: routes whose behaviour contradicts the table. See the report.
const ROUTES: readonly RouteCase[] = [
  route("/api/activation", "GET", ["workspace:view"], () => import("@/app/api/activation/route")),

  // Production's chat and its records: every role (`chat:ask`); editing the model needs `deployment:publish`.
  route(
    "/api/assistant/answers/[answerId]/record/events",
    "POST",
    ["chat:ask"],
    () => import("@/app/api/assistant/answers/[answerId]/record/events/route"),
    { params: () => ({ answerId: uuid() }) },
  ),
  route(
    "/api/assistant/answers/[answerId]/record",
    "GET",
    ["chat:ask"],
    () => import("@/app/api/assistant/answers/[answerId]/record/route"),
    { params: () => ({ answerId: uuid() }) },
  ),
  route(
    "/api/assistant/answers",
    "POST",
    ["chat:ask"],
    () => import("@/app/api/assistant/answers/route"),
  ),
  route(
    "/api/assistant/corrections",
    "POST",
    ["chat:ask"],
    () => import("@/app/api/assistant/corrections/route"),
  ),
  route(
    "/api/assistant/event-answers",
    "POST",
    ["chat:ask"],
    () => import("@/app/api/assistant/event-answers/route"),
  ),
  route(
    "/api/assistant/fixes/preview",
    "POST",
    ["chat:ask"],
    () => import("@/app/api/assistant/fixes/preview/route"),
  ),
  route(
    "/api/assistant/fixes",
    "POST",
    ["deployment:publish"],
    () => import("@/app/api/assistant/fixes/route"),
  ),
  route(
    "/api/assistant/fixes/undo",
    "POST",
    ["deployment:publish"],
    () => import("@/app/api/assistant/fixes/undo/route"),
  ),
  route(
    "/api/assistant/inbox/answer",
    "GET",
    ["deployment:publish"],
    () => import("@/app/api/assistant/inbox/answer/route"),
  ),
  route(
    "/api/assistant/inbox",
    "GET",
    ["deployment:publish"],
    () => import("@/app/api/assistant/inbox/route"),
  ),
  route(
    "/api/assistant/inbox",
    "PATCH",
    ["deployment:publish"],
    () => import("@/app/api/assistant/inbox/route"),
  ),
  route(
    "/api/assistant/records/[recordId]",
    "GET",
    ["chat:ask"],
    () => import("@/app/api/assistant/records/[recordId]/route"),
    { params: () => ({ recordId: uuid() }) },
  ),
  route(
    "/api/assistant/records",
    "GET",
    ["chat:ask"],
    () => import("@/app/api/assistant/records/route"),
  ),
  route(
    "/api/assistant/threads/[threadId]/changes",
    "POST",
    ["deployment:publish"],
    () => import("@/app/api/assistant/threads/[threadId]/changes/route"),
    { params: () => ({ threadId: uuid() }) },
  ),
  route(
    "/api/assistant/threads/[threadId]/compact",
    "POST",
    ["chat:ask"],
    () => import("@/app/api/assistant/threads/[threadId]/compact/route"),
    { params: () => ({ threadId: uuid() }) },
  ),
  route(
    "/api/assistant/threads/[threadId]/replies",
    "GET",
    ["chat:ask"],
    () => import("@/app/api/assistant/threads/[threadId]/replies/route"),
    { params: () => ({ threadId: uuid() }) },
  ),
  ...(["GET", "PATCH", "DELETE"] as const).map((method) =>
    route(
      "/api/assistant/threads/[threadId]",
      method,
      ["chat:ask"],
      () => import("@/app/api/assistant/threads/[threadId]/route"),
      { params: () => ({ threadId: uuid() }) },
    ),
  ),
  route(
    "/api/assistant/threads",
    "GET",
    ["chat:ask"],
    () => import("@/app/api/assistant/threads/route"),
  ),
  route(
    "/api/assistant/verified-answers",
    "DELETE",
    ["deployment:publish"],
    () => import("@/app/api/assistant/verified-answers/route"),
  ),

  route("/api/audit-events", "GET", ["audit:read"], () => import("@/app/api/audit-events/route")),
  route(
    "/api/billing/checkout",
    "POST",
    ["billing:manage"],
    () => import("@/app/api/billing/checkout/route"),
  ),
  route(
    "/api/billing/portal",
    "POST",
    ["billing:manage"],
    () => import("@/app/api/billing/portal/route"),
  ),
  route(
    "/api/cli/authorize",
    "POST",
    ["cli:authorize"],
    () => import("@/app/api/cli/authorize/route"),
  ),
  route(
    "/api/cli/device/approve",
    "POST",
    ["cli:authorize"],
    () => import("@/app/api/cli/device/approve/route"),
  ),

  // The ClickHouse connection: reading it is workspace data, changing it is `connection:manage`.
  route(
    "/api/clickhouse/connection/access",
    "GET",
    ["workspace:view"],
    () => import("@/app/api/clickhouse/connection/access/route"),
  ),
  route(
    "/api/clickhouse/connection/databases",
    "GET",
    ["connection:manage"],
    () => import("@/app/api/clickhouse/connection/databases/route"),
  ),
  route(
    "/api/clickhouse/connection/databases",
    "PUT",
    ["connection:manage"],
    () => import("@/app/api/clickhouse/connection/databases/route"),
  ),
  route(
    "/api/clickhouse/connection",
    "GET",
    ["workspace:view"],
    () => import("@/app/api/clickhouse/connection/route"),
  ),
  route(
    "/api/clickhouse/connection",
    "POST",
    ["connection:manage"],
    () => import("@/app/api/clickhouse/connection/route"),
  ),
  route(
    "/api/clickhouse/connection",
    "PATCH",
    ["connection:manage"],
    () => import("@/app/api/clickhouse/connection/route"),
  ),
  route(
    "/api/clickhouse/connection/switch-to-uploads",
    "POST",
    ["connection:manage"],
    () => import("@/app/api/clickhouse/connection/switch-to-uploads/route"),
  ),
  route(
    "/api/clickhouse/connection/unbounded-checks",
    "GET",
    ["workspace:view"],
    () => import("@/app/api/clickhouse/connection/unbounded-checks/route"),
  ),
  route(
    "/api/clickhouse/connection/unbounded-checks (decline)",
    "POST",
    ["deployment:publish"],
    () => import("@/app/api/clickhouse/connection/unbounded-checks/route"),
    { body: () => ({ answer: "decline" }) },
  ),
  route(
    "/api/clickhouse/connection/unbounded-checks (allow)",
    "POST",
    ["connection:manage"],
    () => import("@/app/api/clickhouse/connection/unbounded-checks/route"),
    { body: () => ({ answer: "allow" }) },
  ),
  route(
    "/api/clickhouse/query-history",
    "GET",
    ["deployment:publish"],
    () => import("@/app/api/clickhouse/query-history/route"),
  ),
  route(
    "/api/clickhouse/query-history",
    "PATCH",
    ["connection:manage"],
    () => import("@/app/api/clickhouse/query-history/route"),
  ),
  route(
    "/api/clickhouse/sample-policy",
    "GET",
    ["deployment:publish"],
    () => import("@/app/api/clickhouse/sample-policy/route"),
  ),
  ...(["PATCH", "POST"] as const).map((method) =>
    route(
      "/api/clickhouse/sample-policy",
      method,
      ["connection:manage"],
      () => import("@/app/api/clickhouse/sample-policy/route"),
    ),
  ),
  route(
    "/api/clickhouse/test",
    "POST",
    // As v1 `connections.test`. The body is invalid, so nothing is ever dialled.
    ["workspace:view"],
    // A one-time connect link authorises its own test; the route's own tests cover that.
    () => import("@/app/api/clickhouse/test/route"),
  ),
  ...(["GET", "POST"] as const).map((method) =>
    route(
      "/api/connect/[token]",
      method,
      ["connection:manage"],
      () => import("@/app/api/connect/[token]/route"),
      { params: (role) => ({ token: connectionLinks[role] }) },
    ),
  ),

  // Dashboards: every role keeps them; the theme is the editors', SQL is `query:view-sql`.
  ...(
    [
      ["GET", [], ["chat:ask"]],
      ["POST", [], ["chat:ask"]],
      ["GET", ["theme"], ["chat:ask"]],
      ["PUT", ["theme"], ["deployment:publish"]],
      ["GET", ["fields"], ["chat:ask"]],
      ["POST", ["tiles", "sql"], ["query:view-sql"]],
    ] as const
  ).map(([method, path, needs]) =>
    route(
      `/api/dashboards/${path.join("/")}`,
      method,
      needs,
      () => import("@/app/api/dashboards/[[...path]]/route"),
      { params: () => ({ path }) },
    ),
  ),

  ...(["GET", "POST"] as const).map((method) =>
    route(
      "/api/deployment-credentials",
      method,
      ["credentials:manage"],
      () => import("@/app/api/deployment-credentials/route"),
    ),
  ),
  route(
    "/api/deployment-credentials/[credentialId]",
    "DELETE",
    ["credentials:manage"],
    () => import("@/app/api/deployment-credentials/[credentialId]/route"),
    { params: () => ({ credentialId: uuid() }) },
  ),
  // The project switcher: every member picks the project their chat works in.
  route("/api/deployment-targets", "GET", [], () => import("@/app/api/deployment-targets/route")),
  route(
    "/api/deployment-targets",
    "POST",
    ["project:create"],
    () => import("@/app/api/deployment-targets/route"),
  ),
  route(
    "/api/deployment-targets/selection",
    "PUT",
    [],
    () => import("@/app/api/deployment-targets/selection/route"),
  ),

  route(
    "/api/deployments/activate",
    "POST",
    ["deployment:publish"],
    () => import("@/app/api/deployments/activate/route"),
  ),
  route(
    "/api/deployments/dashboard-impact",
    "GET",
    ["deployment:publish"],
    () => import("@/app/api/deployments/dashboard-impact/route"),
  ),
  route(
    "/api/deployments/status",
    "GET",
    ["workspace:view"],
    () => import("@/app/api/deployments/status/route"),
  ),
  route(
    "/api/deployments/versions/[version]/rollback",
    "POST",
    ["deployment:publish"],
    () => import("@/app/api/deployments/versions/[version]/rollback/route"),
    { params: () => ({ version: "999999" }) },
  ),
  route(
    "/api/deployments/versions/[version]",
    "GET",
    ["deployment:publish"],
    () => import("@/app/api/deployments/versions/[version]/route"),
    { params: () => ({ version: "999999" }) },
  ),
  route(
    "/api/deployments/versions",
    "GET",
    ["deployment:publish"],
    () => import("@/app/api/deployments/versions/route"),
  ),

  // Named drafts: `deployment:publish`; the list is workspace data.
  ...(
    [
      ["/archive", "GET", () => import("@/app/api/drafts/[draftId]/archive/route")],
      ["/checks", "POST", () => import("@/app/api/drafts/[draftId]/checks/route")],
      ["/impact/replay", "POST", () => import("@/app/api/drafts/[draftId]/impact/replay/route")],
      ["/impact", "GET", () => import("@/app/api/drafts/[draftId]/impact/route")],
      [
        "/measures/validate",
        "POST",
        () => import("@/app/api/drafts/[draftId]/measures/validate/route"),
      ],
      ["/promote", "POST", () => import("@/app/api/drafts/[draftId]/promote/route")],
      ["/refresh-base", "POST", () => import("@/app/api/drafts/[draftId]/refresh-base/route")],
      ["/reopen", "POST", () => import("@/app/api/drafts/[draftId]/reopen/route")],
      ["/review", "GET", () => import("@/app/api/drafts/[draftId]/review/route")],
      ["", "GET", () => import("@/app/api/drafts/[draftId]/route")],
      ["", "PUT", () => import("@/app/api/drafts/[draftId]/route")],
      ["", "PATCH", () => import("@/app/api/drafts/[draftId]/route")],
      ["", "DELETE", () => import("@/app/api/drafts/[draftId]/route")],
      ["/save", "POST", () => import("@/app/api/drafts/[draftId]/save/route")],
      ["/update", "GET", () => import("@/app/api/drafts/[draftId]/update/route")],
      ["/update", "POST", () => import("@/app/api/drafts/[draftId]/update/route")],
    ] as const
  ).map(([suffix, method, load]) =>
    route(`/api/drafts/[draftId]${suffix}`, method, ["deployment:publish"], load, {
      params: draft,
    }),
  ),
  route("/api/drafts", "GET", ["workspace:view"], () => import("@/app/api/drafts/route")),
  route("/api/drafts", "POST", ["deployment:publish"], () => import("@/app/api/drafts/route")),

  // Embedded chat: read `embed:view`, change `embed:manage`, credentials also `credentials:manage`.
  ...(
    [
      ["/access", "GET", ["embed:view"], () => import("@/app/api/embed/access/route")],
      [
        "/access",
        "PUT",
        ["embed:manage", "credentials:manage"],
        () => import("@/app/api/embed/access/route"),
      ],
      ["/app-listing", "GET", ["embed:view"], () => import("@/app/api/embed/app-listing/route")],
      ["/app-listing", "PUT", ["embed:manage"], () => import("@/app/api/embed/app-listing/route")],
      ["/context", "GET", ["embed:view"], () => import("@/app/api/embed/context/route")],
      ["/context", "PUT", ["embed:manage"], () => import("@/app/api/embed/context/route")],
      ["/jwt-issuer", "GET", ["embed:view"], () => import("@/app/api/embed/jwt-issuer/route")],
      [
        "/jwt-issuer",
        "PUT",
        ["embed:manage", "credentials:manage"],
        () => import("@/app/api/embed/jwt-issuer/route"),
      ],
      [
        "/jwt-issuer",
        "DELETE",
        ["embed:manage", "credentials:manage"],
        () => import("@/app/api/embed/jwt-issuer/route"),
      ],
      ["/mcp-grants", "GET", ["embed:manage"], () => import("@/app/api/embed/mcp-grants/route")],
      ["/mcp-grants", "DELETE", ["embed:manage"], () => import("@/app/api/embed/mcp-grants/route")],
      ["/oidc-client", "GET", ["embed:view"], () => import("@/app/api/embed/oidc-client/route")],
      [
        "/oidc-client",
        "PUT",
        ["embed:manage", "credentials:manage"],
        () => import("@/app/api/embed/oidc-client/route"),
      ],
      [
        "/oidc-client",
        "DELETE",
        ["embed:manage", "credentials:manage"],
        () => import("@/app/api/embed/oidc-client/route"),
      ],
      [
        "/permission-sets",
        "GET",
        ["embed:view"],
        () => import("@/app/api/embed/permission-sets/route"),
      ],
      [
        "/permission-sets",
        "POST",
        ["embed:manage"],
        () => import("@/app/api/embed/permission-sets/route"),
      ],
      ["/settings", "GET", ["embed:view"], () => import("@/app/api/embed/settings/route")],
      [
        "/settings",
        "PUT",
        ["embed:manage", "credentials:manage"],
        () => import("@/app/api/embed/settings/route"),
      ],
      ["/signing-keys", "GET", ["embed:view"], () => import("@/app/api/embed/signing-keys/route")],
      [
        "/signing-keys",
        "POST",
        ["embed:manage", "credentials:manage"],
        () => import("@/app/api/embed/signing-keys/route"),
      ],
      [
        "/tenant-limits",
        "GET",
        ["embed:view"],
        () => import("@/app/api/embed/tenant-limits/route"),
      ],
      [
        "/tenant-limits",
        "PUT",
        ["embed:manage"],
        () => import("@/app/api/embed/tenant-limits/route"),
      ],
      ["/tenants", "GET", ["embed:view"], () => import("@/app/api/embed/tenants/route")],
      ["/tenants", "POST", ["embed:manage"], () => import("@/app/api/embed/tenants/route")],
      [
        "/onboarding-access-prove",
        "POST",
        ["embed:manage", "credentials:manage"],
        () => import("@/app/api/onboarding/access/prove/route"),
      ],
    ] as const
  ).map(([suffix, method, needs, load]) =>
    route(
      suffix === "/onboarding-access-prove"
        ? "/api/onboarding/access/prove"
        : `/api/embed${suffix}`,
      method,
      needs,
      load,
    ),
  ),
  ...(
    [
      [
        "/mcp-grants/[grantId]",
        "DELETE",
        ["embed:manage"],
        { grantId: "" },
        () => import("@/app/api/embed/mcp-grants/[grantId]/route"),
      ],
      [
        "/permission-sets/[permissionSetId]",
        "GET",
        ["embed:view"],
        { permissionSetId: "" },
        () => import("@/app/api/embed/permission-sets/[permissionSetId]/route"),
      ],
      [
        "/permission-sets/[permissionSetId]",
        "PUT",
        ["embed:manage"],
        { permissionSetId: "" },
        () => import("@/app/api/embed/permission-sets/[permissionSetId]/route"),
      ],
      [
        "/permission-sets/[permissionSetId]",
        "DELETE",
        ["embed:manage"],
        { permissionSetId: "" },
        () => import("@/app/api/embed/permission-sets/[permissionSetId]/route"),
      ],
      [
        "/signing-keys/[keyId]",
        "DELETE",
        ["embed:manage", "credentials:manage"],
        { keyId: "" },
        () => import("@/app/api/embed/signing-keys/[keyId]/route"),
      ],
      [
        "/tenants/[tenantId]/context",
        "GET",
        ["embed:view"],
        { tenantId: "" },
        () => import("@/app/api/embed/tenants/[tenantId]/context/route"),
      ],
      [
        "/tenants/[tenantId]/context",
        "PUT",
        ["embed:manage"],
        { tenantId: "" },
        () => import("@/app/api/embed/tenants/[tenantId]/context/route"),
      ],
      // A customer's users by the IDs your app sends: `embed:manage`, as the MCP connections list.
      [
        "/tenants/[tenantId]/users",
        "GET",
        ["embed:manage"],
        { tenantId: "" },
        () => import("@/app/api/embed/tenants/[tenantId]/users/route"),
      ],
      [
        "/tenants/[tenantId]",
        "GET",
        ["embed:view"],
        { tenantId: "" },
        () => import("@/app/api/embed/tenants/[tenantId]/route"),
      ],
      [
        "/tenants/[tenantId]",
        "PATCH",
        ["embed:manage"],
        { tenantId: "" },
        () => import("@/app/api/embed/tenants/[tenantId]/route"),
      ],
      [
        "/tenants/[tenantId]",
        "DELETE",
        ["embed:manage"],
        { tenantId: "" },
        () => import("@/app/api/embed/tenants/[tenantId]/route"),
      ],
    ] as const
  ).map(([suffix, method, needs, keys, load]) =>
    route(`/api/embed${suffix}`, method, needs, load, {
      params: () => Object.fromEntries(Object.keys(keys).map((key) => [key, uuid()])),
    }),
  ),

  route("/api/feedback", "POST", ["feedback:create"], () => import("@/app/api/feedback/route")),
  ...(["GET", "POST"] as const).map((method) =>
    route(
      "/api/gateway-credentials",
      method,
      ["credentials:manage"],
      () => import("@/app/api/gateway-credentials/route"),
    ),
  ),
  route(
    "/api/gateway-credentials/[credentialId]",
    "DELETE",
    ["credentials:manage"],
    () => import("@/app/api/gateway-credentials/[credentialId]/route"),
    { params: () => ({ credentialId: uuid() }) },
  ),

  // Approving an MCP client issues it a runtime credential: `mcp:connect`.
  route(
    "/api/oauth/authorize",
    "POST",
    ["mcp:connect"],
    () => import("@/app/api/oauth/authorize/route"),
    {
      body: () => ({ oauthQuery: oauthQuery(), accept: false, roles: [], scopes: [], tenants: [] }),
    },
  ),
  route(
    "/api/oauth/authorize/tenants",
    "POST",
    ["mcp:connect"],
    () => import("@/app/api/oauth/authorize/tenants/route"),
    { body: () => ({ oauthQuery: oauthQuery(), search: "" }) },
  ),

  route(
    "/api/onboarding/customer-scope",
    "GET",
    ["workspace:view"],
    () => import("@/app/api/onboarding/customer-scope/route"),
  ),
  route(
    "/api/onboarding/customer-scope",
    "POST",
    ["deployment:publish"],
    () => import("@/app/api/onboarding/customer-scope/route"),
  ),
  route(
    "/api/onboarding/deployment-status",
    "GET",
    ["workspace:view"],
    () => import("@/app/api/onboarding/deployment-status/route"),
  ),
  // The selected project's name and address, as the project switcher shows every member.
  route(
    "/api/onboarding/deployment-target",
    "GET",
    [],
    () => import("@/app/api/onboarding/deployment-target/route"),
  ),
  route(
    "/api/onboarding/deployment-target",
    "POST",
    ["project:create"],
    () => import("@/app/api/onboarding/deployment-target/route"),
  ),
  route(
    "/api/onboarding/deployment-target",
    "PATCH",
    ["project:create"],
    () => import("@/app/api/onboarding/deployment-target/route"),
  ),
  route(
    "/api/onboarding/events",
    "POST",
    ["deployment:publish"],
    () => import("@/app/api/onboarding/events/route"),
  ),
  route(
    "/api/onboarding/export",
    "POST",
    ["deployment:publish"],
    () => import("@/app/api/onboarding/export/route"),
  ),
  // Whether a new organisation's address is free: any signed-in user.
  route("/api/onboarding/slug", "GET", [], () => import("@/app/api/onboarding/slug/route"), {
    orgless: true,
  }),
  route(
    "/api/onboarding/workspace",
    "POST",
    ["organization:manage", "project:create"],
    () => import("@/app/api/onboarding/workspace/route"),
    {
      // Without an organisation this creates one; the foreign-member check doesn't apply.
      orgless: true,
      // A valid body, or the route answers 400 before it reads the role. The new
      // slug makes an allowed role call Better Auth's updateOrganization, which
      // this suite doesn't provide, so nothing is renamed.
      body: () => ({
        organisation: { name: "Isolation renamed" },
        project: { name: "Isolation renamed" },
        slug: `iso-renamed-${randomUUID().slice(0, 8)}`,
      }),
    },
  ),
  route(
    "/api/organization/access-policy",
    "GET",
    ["organization:manage"],
    () => import("@/app/api/organization/access-policy/route"),
  ),
  route(
    "/api/organization/access-policy",
    "PUT",
    ["organization:manage"],
    () => import("@/app/api/organization/access-policy/route"),
  ),

  // The data-model editor: `deployment:publish`; its chat is `chat:ask`; a reset is the Admins'.
  ...(
    [
      ["/business-profile", "GET", () => import("@/app/api/semantic-draft/business-profile/route")],
      [
        "/business-profile",
        "PATCH",
        () => import("@/app/api/semantic-draft/business-profile/route"),
      ],
      [
        "/column-semantics",
        "POST",
        () => import("@/app/api/semantic-draft/column-semantics/route"),
      ],
      [
        "/document-decisions",
        "GET",
        () => import("@/app/api/semantic-draft/document-decisions/route"),
      ],
      [
        "/document-decisions",
        "POST",
        () => import("@/app/api/semantic-draft/document-decisions/route"),
      ],
      ["/grain-checks", "POST", () => import("@/app/api/semantic-draft/grain-checks/route")],
      ["/issues", "POST", () => import("@/app/api/semantic-draft/issues/route")],
      ["/join-candidates", "POST", () => import("@/app/api/semantic-draft/join-candidates/route")],
      ["/ledger", "GET", () => import("@/app/api/semantic-draft/ledger/route")],
      [
        "/measure-confidence",
        "GET",
        () => import("@/app/api/semantic-draft/measure-confidence/route"),
      ],
      [
        "/measure-confirmations",
        "POST",
        () => import("@/app/api/semantic-draft/measure-confirmations/route"),
      ],
      ["/measures", "POST", () => import("@/app/api/semantic-draft/measures/route")],
      ["/number-checks", "GET", () => import("@/app/api/semantic-draft/number-checks/route")],
      ["/number-checks", "POST", () => import("@/app/api/semantic-draft/number-checks/route")],
      ["/passing", "GET", () => import("@/app/api/semantic-draft/passing/route")],
      ["/passing", "POST", () => import("@/app/api/semantic-draft/passing/route")],
      ["/publish", "GET", () => import("@/app/api/semantic-draft/publish/route")],
      ["/query-history", "GET", () => import("@/app/api/semantic-draft/query-history/route")],
      ["/query-history", "POST", () => import("@/app/api/semantic-draft/query-history/route")],
      ["", "GET", () => import("@/app/api/semantic-draft/route")],
      ["", "PATCH", () => import("@/app/api/semantic-draft/route")],
      ["", "POST", () => import("@/app/api/semantic-draft/route")],
      ["/runs", "GET", () => import("@/app/api/semantic-draft/runs/route")],
      ["/runs", "POST", () => import("@/app/api/semantic-draft/runs/route")],
      ["/save", "POST", () => import("@/app/api/semantic-draft/save/route")],
      ["/setup", "PATCH", () => import("@/app/api/semantic-draft/setup/route")],
    ] as const
  ).map(([suffix, method, load]) =>
    route(`/api/semantic-draft${suffix}`, method, ["deployment:publish"], load),
  ),
  route(
    "/api/semantic-draft",
    "DELETE",
    ["deployment:publish", "organization:manage"],
    () => import("@/app/api/semantic-draft/route"),
  ),
  ...(["GET", "POST", "DELETE"] as const).map((method) =>
    route(
      "/api/semantic-draft/chat",
      method,
      ["chat:ask"],
      () => import("@/app/api/semantic-draft/chat/route"),
    ),
  ),

  route(
    "/api/settings/dashboard-cache",
    "PUT",
    ["deployment:publish"],
    () => import("@/app/api/settings/dashboard-cache/route"),
  ),
  route(
    "/api/sidebar-navigation",
    "GET",
    ["workspace:view"],
    () => import("@/app/api/sidebar-navigation/route"),
  ),

  // Uploaded files: changes need `connection:manage`.
  route("/api/uploads", "GET", ["workspace:view"], () => import("@/app/api/uploads/route"), {}),
  route("/api/uploads", "POST", ["connection:manage"], () => import("@/app/api/uploads/route")),
  route(
    "/api/uploads/[id]",
    "DELETE",
    ["connection:manage"],
    () => import("@/app/api/uploads/[id]/route"),
    {
      params: () => ({ id: uuid() }),
    },
  ),
  ...(
    [
      ["/complete", () => import("@/app/api/uploads/[id]/complete/route")],
      ["/retry", () => import("@/app/api/uploads/[id]/retry/route")],
    ] as const
  ).map(([suffix, load]) =>
    route(`/api/uploads/[id]${suffix}`, "POST", ["connection:manage"], load, {
      params: () => ({ id: uuid() }),
    }),
  ),
];

/**
 * The `/v1` operations (decision 0019), each with the capability the table
 * gives it. `feedback.create` has no `/v1` route (connector only), so it isn't
 * here; the inventory test below fails if the registry and this list drift.
 */
const V1: readonly (readonly [Method, string, Capability, string])[] = [
  ["PATCH", "/org", "organization:manage", "organization.update"],
  ["GET", "/org/access-policy", "organization:manage", "org.accessPolicy"],
  ["PUT", "/org/access-policy", "organization:manage", "org.setAccessPolicy"],
  ["GET", "/org/audit", "audit:read", "audit.list"],
  ["GET", "/org/management-tokens", "workspace:view", "managementTokens.list"],
  ["DELETE", "/org/management-tokens/{token}", "cli:authorize", "managementTokens.revoke"],
  ["GET", "/org/members", "organization:manage", "members.list"],
  ["POST", "/org/members/invitations", "organization:manage", "members.invite"],
  [
    "DELETE",
    "/org/members/invitations/{invitation}",
    "organization:manage",
    "members.cancelInvitation",
  ],
  ["DELETE", "/org/members/{member}", "organization:manage", "members.remove"],
  ["PATCH", "/org/members/{member}", "organization:manage", "members.changeRole"],
  ["GET", "/org/usage", "workspace:view", "usage.get"],
  ["GET", "/projects", "workspace:view", "projects.list"],
  ["POST", "/projects", "project:create", "projects.create"],
  ["GET", "/projects/{project}", "workspace:view", "projects.get"],
  ["PATCH", "/projects/{project}", "project:create", "projects.rename"],
  ["GET", "/projects/{project}/api-keys", "credentials:manage", "apiKeys.list"],
  ["POST", "/projects/{project}/api-keys", "credentials:manage", "apiKeys.create"],
  ["DELETE", "/projects/{project}/api-keys/{key}", "credentials:manage", "apiKeys.revoke"],
  ["GET", "/projects/{project}/connect-info", "workspace:view", "projects.connectInfo"],
  ["GET", "/projects/{project}/connection", "workspace:view", "connections.get"],
  ["POST", "/projects/{project}/connection", "connection:manage", "connections.save"],
  ["POST", "/projects/{project}/connection/link", "connection:manage", "connections.link"],
  [
    "GET",
    "/projects/{project}/connection/query-history",
    "workspace:view",
    "connections.queryHistory",
  ],
  [
    "PATCH",
    "/projects/{project}/connection/query-history",
    "connection:manage",
    "connections.setQueryHistory",
  ],
  ["POST", "/projects/{project}/connection/test", "workspace:view", "connections.test"],
  ["GET", "/projects/{project}/customers/access", "embed:view", "customerAccess.get"],
  ["PATCH", "/projects/{project}/customers/access", "credentials:manage", "customerAccess.setMode"],
  [
    "POST",
    "/projects/{project}/customers/access/key",
    "credentials:manage",
    "customerAccess.createKey",
  ],
  [
    "POST",
    "/projects/{project}/customers/access/prove",
    "credentials:manage",
    "customerAccess.prove",
  ],
  ["GET", "/projects/{project}/customers/app-listing", "embed:view", "customerApp.get"],
  ["PUT", "/projects/{project}/customers/app-listing", "embed:manage", "customerApp.set"],
  ["GET", "/projects/{project}/customers/context", "embed:view", "customerContext.get"],
  ["PUT", "/projects/{project}/customers/context", "embed:manage", "customerContext.set"],
  ["DELETE", "/projects/{project}/customers/jwt-issuer", "credentials:manage", "jwtIssuer.remove"],
  ["GET", "/projects/{project}/customers/jwt-issuer", "embed:view", "jwtIssuer.get"],
  ["PUT", "/projects/{project}/customers/jwt-issuer", "credentials:manage", "jwtIssuer.save"],
  ["GET", "/projects/{project}/customers/limits", "embed:view", "customerLimits.get"],
  ["PATCH", "/projects/{project}/customers/limits", "embed:manage", "customerLimits.set"],
  ["GET", "/projects/{project}/customers/mcp-grants", "embed:manage", "tenantGrants.list"],
  [
    "POST",
    "/projects/{project}/customers/mcp-grants/revoke-tenant",
    "embed:manage",
    "tenantGrants.revokeTenant",
  ],
  [
    "DELETE",
    "/projects/{project}/customers/mcp-grants/{grant}",
    "embed:manage",
    "tenantGrants.revoke",
  ],
  [
    "DELETE",
    "/projects/{project}/customers/oidc-client",
    "credentials:manage",
    "oidcClient.remove",
  ],
  ["GET", "/projects/{project}/customers/oidc-client", "embed:view", "oidcClient.get"],
  ["PUT", "/projects/{project}/customers/oidc-client", "credentials:manage", "oidcClient.save"],
  ["GET", "/projects/{project}/customers/permission-sets", "embed:view", "permissionSets.list"],
  [
    "POST",
    "/projects/{project}/customers/permission-sets",
    "embed:manage",
    "permissionSets.create",
  ],
  [
    "DELETE",
    "/projects/{project}/customers/permission-sets/{permissionSet}",
    "embed:manage",
    "permissionSets.remove",
  ],
  [
    "PATCH",
    "/projects/{project}/customers/permission-sets/{permissionSet}",
    "embed:manage",
    "permissionSets.update",
  ],
  ["GET", "/projects/{project}/customers/settings", "embed:view", "customerSettings.get"],
  ["PATCH", "/projects/{project}/customers/settings", "credentials:manage", "customerSettings.set"],
  ["GET", "/projects/{project}/customers/signing-keys", "embed:view", "signingKeys.list"],
  [
    "POST",
    "/projects/{project}/customers/signing-keys",
    "credentials:manage",
    "signingKeys.create",
  ],
  [
    "DELETE",
    "/projects/{project}/customers/signing-keys/{key}",
    "credentials:manage",
    "signingKeys.revoke",
  ],
  ["GET", "/projects/{project}/customers/tenants", "embed:view", "tenants.list"],
  ["POST", "/projects/{project}/customers/tenants", "embed:manage", "tenants.create"],
  ["DELETE", "/projects/{project}/customers/tenants/{tenant}", "embed:manage", "tenants.remove"],
  ["PATCH", "/projects/{project}/customers/tenants/{tenant}", "embed:manage", "tenants.update"],
  ["GET", "/projects/{project}/deploy-keys", "credentials:manage", "deployKeys.list"],
  ["POST", "/projects/{project}/deploy-keys", "credentials:manage", "deployKeys.create"],
  ["DELETE", "/projects/{project}/deploy-keys/{key}", "credentials:manage", "deployKeys.revoke"],
  ["GET", "/projects/{project}/drafts", "workspace:view", "drafts.list"],
  ["POST", "/projects/{project}/drafts/open", "deployment:publish", "drafts.open"],
  ["DELETE", "/projects/{project}/drafts/{draft}", "deployment:publish", "drafts.delete"],
  ["GET", "/projects/{project}/drafts/{draft}", "deployment:publish", "drafts.get"],
  ["PATCH", "/projects/{project}/drafts/{draft}", "deployment:publish", "drafts.rename"],
  ["POST", "/projects/{project}/drafts/{draft}/answers", "deployment:publish", "drafts.answer"],
  ["GET", "/projects/{project}/drafts/{draft}/archive", "deployment:publish", "drafts.archived"],
  ["POST", "/projects/{project}/drafts/{draft}/checks", "deployment:publish", "drafts.checks"],
  ["GET", "/projects/{project}/drafts/{draft}/evidence", "deployment:publish", "drafts.evidence"],
  ["GET", "/projects/{project}/drafts/{draft}/findings", "deployment:publish", "drafts.findings"],
  ["GET", "/projects/{project}/drafts/{draft}/impact", "deployment:publish", "drafts.impact"],
  ["POST", "/projects/{project}/drafts/{draft}/promote", "deployment:publish", "drafts.promote"],
  [
    "POST",
    "/projects/{project}/drafts/{draft}/refresh-base",
    "deployment:publish",
    "drafts.refreshBase",
  ],
  ["POST", "/projects/{project}/drafts/{draft}/reopen", "deployment:publish", "drafts.reopen"],
  ["POST", "/projects/{project}/drafts/{draft}/replay", "deployment:publish", "drafts.replay"],
  ["GET", "/projects/{project}/drafts/{draft}/review", "deployment:publish", "drafts.review"],
  ["GET", "/projects/{project}/drafts/{draft}/run", "deployment:publish", "drafts.runStatus"],
  ["POST", "/projects/{project}/drafts/{draft}/run", "deployment:publish", "drafts.run"],
  ["POST", "/projects/{project}/drafts/{draft}/save", "deployment:publish", "drafts.save"],
  ["PATCH", "/projects/{project}/drafts/{draft}/setup", "deployment:publish", "drafts.setup"],
  ["GET", "/projects/{project}/drafts/{draft}/update", "deployment:publish", "drafts.update"],
  ["POST", "/projects/{project}/drafts/{draft}/update", "deployment:publish", "drafts.applyUpdate"],
  ["GET", "/projects/{project}/logs", "workspace:view", "logs.query"],
  ["GET", "/projects/{project}/logs/{requestId}", "workspace:view", "logs.get"],
  ["GET", "/projects/{project}/onboarding/customer-scope", "workspace:view", "customerScope.list"],
  [
    "POST",
    "/projects/{project}/onboarding/customer-scope/confirm",
    "deployment:publish",
    "customerScope.confirmShared",
  ],
  ["GET", "/projects/{project}/releases", "workspace:view", "releases.list"],
  ["GET", "/projects/{project}/releases/live", "workspace:view", "releases.status"],
  ["GET", "/projects/{project}/releases/{version}", "workspace:view", "releases.get"],
  [
    "POST",
    "/projects/{project}/releases/{version}/rollback",
    "deployment:publish",
    "releases.rollback",
  ],
  ["GET", "/projects/{project}/sample-policy", "deployment:publish", "samplePolicy.get"],
  ["PUT", "/projects/{project}/sample-policy", "connection:manage", "samplePolicy.set"],
];

/** Bodies that keep an allowed call from doing real work past the role check. */
const V1_BODIES: Readonly<Record<string, unknown>> = {
  // With every field defaulted this runs a proof through the customer origin.
  "customerAccess.prove": { origin: "not a url" },
};

function v1Case([method, template, capability, name]: (typeof V1)[number]): RouteCase {
  return {
    route: `/v1${template} (${name})`,
    method,
    needs: [capability],
    load: async () => {
      const routeModule = template.startsWith("/org")
        ? await import("@/app/v1/org/[[...path]]/route")
        : await import("@/app/v1/projects/[[...path]]/route");
      return routeModule as RouteModule;
    },
    params: () => {
      const segments = template
        .split("/")
        .slice(2)
        .map((segment) => {
          if (segment === "{project}") return acme.production.slug;
          if (segment === "{version}") return "999999";
          return segment.startsWith("{") ? uuid() : segment;
        });
      return { path: segments };
    },
    ...(V1_BODIES[name] ? { body: () => V1_BODIES[name] } : {}),
  };
}

const CASES: readonly RouteCase[] = [...ROUTES, ...V1.map(v1Case)];

function requestFor(c: RouteCase, caller: Caller, projectId?: string): Request {
  const headers = new Headers({
    origin: ORIGIN,
    "sec-fetch-site": "same-origin",
    "content-type": "application/json",
  });
  if (caller) {
    headers.set("x-iso-user", caller.userId);
    headers.set("x-iso-org", caller.organizationId);
  }
  if (projectId) headers.set("cookie", `hypequery-project=${projectId}`);
  const url = new URL(c.route.replace(/ \(.*\)$/, "").replace(/\[[^\]]+\]/g, "x"), ORIGIN);
  const body = c.method === "GET" ? undefined : JSON.stringify(c.body ? c.body() : {});
  return new Request(url, { method: c.method, headers, body });
}

async function call(c: RouteCase, caller: Caller, role: Role = "owner", projectId?: string) {
  const routeModule = await c.load();
  const handler = routeModule[c.method];
  if (!handler) throw new Error(`${c.route} exports no ${c.method}.`);
  const request = requestFor(c, caller, projectId ?? acme.production.id);
  try {
    return await handler(request, { params: Promise.resolve(c.params?.(role) ?? {}) });
  } catch (error) {
    // Next answers a thrown handler with a 500: the role check has passed by then.
    return new Response(String(error), { status: 500 });
  }
}

const statusOf = async (c: RouteCase, caller: Caller, role?: Role) =>
  (await call(c, caller, role)).status;

beforeAll(async () => {
  // Nothing here may reach the network: no Stripe, no ClickHouse, no model.
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown) => {
      throw new Error(`member-roles suite: network is disabled (${String(input)}).`);
    }),
  );
  mocks.getSession.mockImplementation(async ({ headers }: { headers: Headers }) => {
    const userId = headers.get("x-iso-user");
    if (!userId) return null;
    return {
      user: { id: userId, email: `${userId}@isolation.test`, name: userId, emailVerified: true },
      session: {
        id: `session-${userId}`,
        userId,
        activeOrganizationId: headers.get("x-iso-org"),
      },
    };
  });
  // Better Auth answers with the session's active organisation; membership is checked by the app.
  mocks.getFullOrganization.mockImplementation(async ({ headers }: { headers: Headers }) => {
    const organizationId = headers.get("x-iso-org");
    if (!headers.get("x-iso-user") || !organizationId) return null;
    const [row] = await db
      .select()
      .from(organization)
      .where(eq(organization.id, organizationId))
      .limit(1);
    return row ? { ...row, members: [], invitations: [], teams: [] } : null;
  });

  await purgeIsolationRows();
  acme = await seedOrganisation("roles-acme");
  globex = await seedOrganisation("roles-globex");
  members.owner = acme.ownerId;
  for (const role of ["admin", "member", "analyst"] as const) {
    members[role] = await seedUser(`roles-${role}`);
    await addMember(acme.organizationId, members[role], role);
  }
  for (const role of ROLES) {
    connectionLinks[role] = (
      await createConnectionLink({
        organizationId: acme.organizationId,
        projectId: acme.production.id,
        userId: members[role],
      })
    ).token;
  }
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await purgeIsolationRows();
});

const memberOf = (role: Role): Caller => ({
  userId: members[role],
  organizationId: acme.organizationId,
});

describe("route inventory", () => {
  it("covers every /v1 operation with a route, at the capability the table gives it", () => {
    const served = OPERATIONS.filter((operation) => operation.name !== "feedback.create").map(
      (operation) => [
        operation.http.method,
        operation.http.path,
        operation.capability,
        operation.name,
      ],
    );
    const sort = (rows: readonly (readonly string[])[]) =>
      [...rows].map((row) => row.join(" ")).sort();
    expect(sort(served)).toEqual(sort(V1));
  });
});

describe.each(CASES)("$method $route", (c) => {
  for (const role of ROLES) {
    const allowed = c.needs.every((capability) => can(role, capability));
    const mismatch = c.mismatch?.roles.includes(role) ? c.mismatch.note : undefined;
    const cell = mismatch ? it.fails : it;
    const name = `${role}: ${allowed ? "allowed" : "403"}${mismatch ? ` (MISMATCH: ${mismatch})` : ""}`;
    cell(name, async () => {
      const status = await statusOf(c, memberOf(role), role);
      if (allowed) expect([401, 403], `got ${status}`).not.toContain(status);
      else expect(status).toBe(403);
    });
  }

  it("no session: 401", async () => {
    expect(await statusOf(c, null)).toBe(401);
  });

  if (!c.orgless) {
    // Globex's Owner with Acme selected: a session for an organisation they don't belong to.
    it("another organisation's Owner never reaches this organisation", async () => {
      const status = await statusOf(c, {
        userId: globex.ownerId,
        organizationId: acme.organizationId,
      });
      expect([401, 403, 404, 410]).toContain(status);
    });
  }
});

describe("another organisation's project", () => {
  const ownGlobex = (): Caller => ({
    userId: globex.ownerId,
    organizationId: globex.organizationId,
  });

  it("a project cookie naming Acme's project resolves to the member's own", async () => {
    const response = await call(
      route(
        "/api/onboarding/deployment-target",
        "GET",
        [],
        () => import("@/app/api/onboarding/deployment-target/route"),
      ),
      ownGlobex(),
      "owner",
      acme.production.id,
    );
    expect(response.status).toBe(200);
    const { target } = (await response.json()) as { target: { project: { id: string } } };
    expect(target.project.id).not.toBe(acme.production.id);
    expect([globex.production.id, globex.staging.id, globex.other.id]).toContain(target.project.id);
  });

  it("/v1 resolves a project slug inside the caller's organisation only", async () => {
    const response = await call(
      v1Case(["GET", "/projects/{project}", "workspace:view", "projects.get"]),
      ownGlobex(),
    );
    expect(response.status).toBe(200);
    // `analytics` is a slug in both organisations: the release must be Globex's.
    const { currentRevision } = (await response.json()) as { currentRevision: string };
    expect(currentRevision).toBe(globex.production.revision);
    expect(currentRevision).not.toBe(acme.production.revision);
  });

  it("an MCP approval for Acme's endpoint is not found for Globex's Owner", async () => {
    const tenants = ROUTES.find((c) => c.route === "/api/oauth/authorize/tenants")!;
    expect(await statusOf(tenants, ownGlobex())).toBe(404);
  });

  it("Acme's connection link is unusable by Globex's Owner", async () => {
    const connect = ROUTES.find((c) => c.route === "/api/connect/[token]" && c.method === "GET")!;
    expect(await statusOf(connect, ownGlobex(), "owner")).toBe(410);
  });
});
