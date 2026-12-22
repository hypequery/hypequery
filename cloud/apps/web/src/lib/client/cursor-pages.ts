/**
 * Pages a server lists by cursor (request logs, audit log): `?cursor=` is
 * this page, and `?back=` keeps the cursors of the pages before it (""
 * for the first), so Previous returns to the page you came from.
 */
export function cursorPageSearch(
  current: URLSearchParams,
  direction: "previous" | "next",
  nextCursor: string | null,
): URLSearchParams {
  const search = new URLSearchParams(current.toString());
  const cursor = current.get("cursor");
  const trail = current.get("back")?.split(",") ?? [];
  const [to, back] =
    direction === "next"
      ? [nextCursor, [...trail, cursor ?? ""]]
      : [trail.at(-1) ?? null, trail.slice(0, -1)];
  if (to) search.set("cursor", to);
  else search.delete("cursor");
  if (back.length && to) search.set("back", back.join(","));
  else search.delete("back");
  return search;
}

/** Whether there is a page before this one. */
export const hasPreviousCursorPage = (current: URLSearchParams) => current.has("cursor");
