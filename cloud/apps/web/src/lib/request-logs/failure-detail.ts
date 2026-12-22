/**
 * What a request log row keeps beyond its code, so Logs can say
 * what failed and where it came from. Both are bounded allow-lists: names
 * from the caller's own query and the app's own ids, never SQL, values or
 * provider text.
 */

/** Where in the request a failure points, as the caller was told. */
export type RequestLogFailureDetail = {
  /** The input path, e.g. `filters[0].field`. */
  readonly path?: string;
  /** Fields the gateway refused, e.g. a dimension the release doesn't have. */
  readonly fields?: readonly string[];
};

/** Which app screen sent the request. */
export type RequestLogOrigin = {
  readonly kind: "dashboard-tile";
  readonly dashboardId: string;
  readonly tileId: string;
};

const MAX_FIELDS = 20;
const NAME = /^[\p{L}\p{N}_.[\]\-:]{1,128}$/u;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The detail, kept only in the shape above; null when nothing is left. */
export function retainedFailureDetail(
  detail: { readonly path?: unknown; readonly fields?: unknown } | null | undefined,
): RequestLogFailureDetail | null {
  if (!detail) return null;
  const path = typeof detail.path === "string" && NAME.test(detail.path) ? detail.path : undefined;
  const fields = Array.isArray(detail.fields)
    ? detail.fields
        .filter((field): field is string => typeof field === "string" && NAME.test(field))
        .slice(0, MAX_FIELDS)
    : [];
  if (!path && fields.length === 0) return null;
  return { ...(path ? { path } : {}), ...(fields.length ? { fields } : {}) };
}

/** The origin, kept only when every id is one of the app's own. */
export function retainedOrigin(
  origin: RequestLogOrigin | null | undefined,
): RequestLogOrigin | null {
  if (!origin || origin.kind !== "dashboard-tile") return null;
  if (!ID.test(origin.dashboardId) || !ID.test(origin.tileId)) return null;
  return { kind: "dashboard-tile", dashboardId: origin.dashboardId, tileId: origin.tileId };
}
