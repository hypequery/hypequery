/** Dashboards live on the chat route, beside the chat sidebar. */
export const DASHBOARDS_HREF = "/dashboards";

export const dashboardHref = (id: string) => `${DASHBOARDS_HREF}/${encodeURIComponent(id)}`;

/** The tile editor's own page: a dashboard's tile, or `new` for one to add. */
export const NEW_TILE = "new";

/**
 * The tile editor's own page for a tile of a dashboard, or a new one. `view`
 * carries the viewer's dashboard filters (the dashboard's query string), and
 * `back` where Cancel and Save return: the dashboard, or a chat with it open.
 */
export function tileEditorHref(
  dashboardId: string,
  tileId: string | null,
  options: {
    readonly tab?: string;
    readonly view?: string;
    readonly back?: string;
    /** A new funnel or retention tile; a chart when absent. */
    readonly kind?: "funnel" | "retention";
  } = {},
) {
  const query = new URLSearchParams();
  if (options.kind && !tileId) query.set("kind", options.kind);
  if (options.tab && options.tab !== "data") query.set("tab", options.tab);
  if (options.view) query.set("view", options.view);
  if (options.back) query.set("back", options.back);
  const search = query.toString();
  const path = `${dashboardHref(dashboardId)}/tiles/${encodeURIComponent(tileId ?? NEW_TILE)}`;
  return search ? `${path}?${search}` : path;
}

/**
 * Where a page may send the member back to: a path on this app only, never
 * another site (`//host`, `/\\host`, `https:`). Anything else is `fallback`.
 */
export function safeBack(back: string | null | undefined, fallback: string): string {
  if (!back || !back.startsWith("/") || back.startsWith("//") || back.startsWith("/\\"))
    return fallback;
  return back;
}

/**
 * "Edit with chat": the dashboard's own chat with the dashboard open
 * beside it, or a new chat on it when it has none yet. Chat on the left, the
 * dashboard on the right, as when the assistant builds one.
 */
export function dashboardChatHref(dashboard: {
  readonly id: string;
  readonly homeThreadId?: string | null;
}) {
  return chatHref(dashboard.homeThreadId ?? null, dashboard.id);
}

/**
 * A Production chat's address: the chat, and the dashboard open beside it.
 * Every view has one, so a reload, a shared link, or Back and Forward lead
 * to the same view.
 */
export function chatHref(
  threadId: string | null,
  dashboardId: string | null = null,
  /** An answer's trace open beside the chat. */
  traceId: string | null = null,
) {
  const query = new URLSearchParams();
  if (threadId) query.set("thread", threadId);
  if (dashboardId) query.set("dashboard", dashboardId);
  if (traceId) query.set("trace", traceId);
  const search = query.toString();
  return search ? `/chat?${search}` : "/chat";
}

/** An answer's trace at its own address (Level 3); a record id for a turn with no answer. */
export const traceHref = (answerId: string) => `/chat/trace/${encodeURIComponent(answerId)}`;

/** Tells the chat sidebar a chat started or changed, so it lists it. */
export const CHAT_THREADS_CHANGED = "hypequery:chat-threads-changed";
