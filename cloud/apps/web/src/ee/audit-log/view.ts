import { roleLabel } from "@/lib/organizations/capabilities";
import type { AuditActorType, AuditMetadata } from "@/lib/audit/events";

type Viewable = {
  readonly actorType: AuditActorType;
  readonly actorUserId: string | null;
  readonly actorName: string | null;
  readonly actorEmail: string | null;
  readonly action: string;
  readonly targetId: string | null;
  readonly metadata: AuditMetadata;
};

/**
 * A URL as the log shows it: host and path, without the scheme or a query.
 * The path matters: shared identity-provider hosts (a Cognito pool, an Entra
 * tenant, a Keycloak realm) tell issuers apart by it.
 */
function shownUrl(url: string): string {
  return url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/[?#].*$/, "");
}

function list(metadata: AuditMetadata, key: string): string | null {
  const value = metadata[key];
  return Array.isArray(value) && value.length ? value.join(", ") : null;
}

/** `before → after` when the stored previous value differs, else the value. */
function changed(before: string | null, after: string | null): string | null {
  if (!after) return before;
  return before && before !== after ? `${before} → ${after}` : after;
}

/** A JWT issuer save or removal: issuer, keys, tenant claim, and the access it sets. */
function issuerSummary(m: AuditMetadata): string {
  const url = (key: string) => {
    const value = text(m, key);
    return value ? shownUrl(value) : null;
  };
  const previousTenant = text(m, "previousTenantClaim");
  const tenant = text(m, "tenantClaim");
  // A change in the query string alone (a B2C policy) is stored as jwksUriChanged,
  // since the log keeps no query: the keys show as changed, `?…` marking where.
  const keysChanged = m.jwksUriChanged === true && url("previousJwksUri") === url("jwksUri");
  const keys = keysChanged
    ? `${url("previousJwksUri")}?… → ${url("jwksUri")}?…`
    : changed(url("previousJwksUri"), url("jwksUri"));
  const roles = list(m, "roles");
  const scopes = list(m, "scopes");
  return [
    changed(url("previousIssuer"), url("issuer")),
    keys ? `keys ${keys}` : null,
    previousTenant && previousTenant !== tenant
      ? `tenant claim ${previousTenant} → ${tenant}`
      : null,
    roles ? `roles ${roles}` : null,
    scopes ? `scopes ${scopes}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

function text(metadata: AuditMetadata, key: string): string | null {
  const value = metadata[key];
  return typeof value === "string" || typeof value === "number" ? String(value) : null;
}

/** How a member acted when it wasn't in the dashboard (AG-09e-2). */
const VIA_LABELS: Readonly<Record<string, string>> = {
  "management-token": "management token",
  connector: "Claude connector",
};

/** Who acted, in a few words. */
export function auditActorLabel(event: Viewable): string {
  const person = event.actorName || event.actorEmail || (event.actorUserId ? "Deleted user" : null);
  if (event.actorType === "system") return "System";
  if (event.actorType === "api_key")
    return person ? `Deploy key (issued by ${person})` : "Deploy key";
  const via = text(event.metadata, "via");
  const label = via && Object.hasOwn(VIA_LABELS, via) ? VIA_LABELS[via] : undefined;
  return label ? `${person ?? "Unknown user"} (${label})` : (person ?? "Unknown user");
}

const KEY_KINDS: Readonly<Record<string, string>> = {
  server: "API key",
  oauth: "MCP connection",
  deploy: "Deploy key",
  cli: "CLI sign-in",
  management: "Management token",
};

/** What changed, in one line, from the event's non-secret metadata. */
export function auditEventSummary(event: Viewable): string {
  const m = event.metadata;
  if (event.action.startsWith("release.")) {
    // Events from before track X also name an environment; only the project is shown.
    const draft = text(m, "draftName");
    return [event.targetId, text(m, "project"), draft ? `from draft ${draft}` : null]
      .filter(Boolean)
      .join(" · ");
  }
  if (event.action === "member.role_changed") {
    const previous = text(m, "previousRole");
    const role = text(m, "role");
    return `${text(m, "email") ?? "Member"}: ${roleLabel(previous)} → ${roleLabel(role)}`;
  }
  if (event.action.startsWith("member.")) {
    const role = text(m, "role");
    return [text(m, "email"), role ? roleLabel(role) : null].filter(Boolean).join(" · ");
  }
  if (/^(member_group|dashboard_tag|dashboard)\./.test(event.action)) {
    const tag = text(m, "tag");
    return [
      tag ? `“${changed(text(m, "previousTag"), tag)}”` : null,
      changed(text(m, "previousGroup"), text(m, "group")),
      text(m, "email"),
      list(m, "tags") ? `tags ${list(m, "tags")}` : null,
      list(m, "datasets") ? `datasets ${list(m, "datasets")}` : null,
      event.action.startsWith("dashboard.") ? `dashboard ${event.targetId}` : null,
    ]
      .filter(Boolean)
      .join(" · ");
  }
  if (event.action.startsWith("dataset.limit_"))
    return [event.targetId, text(m, "group")].filter(Boolean).join(" · ");
  if (event.action.startsWith("api_key.")) {
    const kind = text(m, "kind");
    const label = text(m, "label");
    const prefix = text(m, "tokenPrefix");
    return [
      (kind && KEY_KINDS[kind]) || "Key",
      label ? `“${label}”` : null,
      prefix && prefix !== label ? prefix : null,
    ]
      .filter(Boolean)
      .join(" · ");
  }
  if (event.action.startsWith("signing_key.")) {
    const label = text(m, "label");
    return [label ? `“${label}”` : null, text(m, "kid")].filter(Boolean).join(" · ");
  }
  if (event.action === "dataset.shared_confirmed") {
    const column = text(m, "column");
    return [event.targetId, column ? `has ${column}, shared with every customer` : null]
      .filter(Boolean)
      .join(" · ");
  }
  if (event.action === "connection.saved") {
    return [text(m, "host"), text(m, "database"), text(m, "username")].filter(Boolean).join(" · ");
  }
  if (event.action === "connection.switched") {
    return text(m, "to") === "upload" ? "to uploaded files" : "to your own ClickHouse";
  }
  if (event.action.startsWith("upload.")) {
    return [text(m, "filename"), text(m, "table")].filter(Boolean).join(" · ");
  }
  if (event.action === "customer_app.listing_changed") {
    const listed = m.enabled === true;
    return [text(m, "displayName"), listed ? "listed in the hypequery app" : "not listed"]
      .filter(Boolean)
      .join(" · ");
  }
  if (
    event.action === "customer_access.jwt_issuer_saved" ||
    event.action === "customer_access.jwt_issuer_removed"
  ) {
    return issuerSummary(m);
  }
  if (event.action === "customer_access.mode_changed") {
    const from = text(m, "previousMode");
    const to = text(m, "mode");
    return from && to ? `${from} → ${to}` : (to ?? "");
  }
  if (event.action === "customer_access.tenant_limits_changed") {
    const rate = text(m, "requestsPerMinute");
    const daily = text(m, "dailyExecutions");
    // Events from before the chat allowance don't carry it.
    const chat = m && "chatTokensPerMonth" in m ? text(m, "chatTokensPerMonth") : undefined;
    return [
      `${rate ?? "default"} a minute`,
      `${daily ?? "default"} a day`,
      chat === undefined ? null : `${chat ?? "default"} chat tokens a month`,
      "per customer",
    ]
      .filter(Boolean)
      .join(" · ");
  }
  if (event.action.startsWith("billing.")) {
    const from = text(m, "previousPlan");
    const to = text(m, "plan");
    return from && to ? `${from} → ${to}` : (to ?? "");
  }
  return event.targetId ?? "";
}
