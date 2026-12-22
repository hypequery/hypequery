/** The title a duplicated analysis gets, kept within the 120-character limit. */
export function copyTitle(title: string): string {
  const prefix = "Copy of ";
  if (title.startsWith(prefix)) return title;
  // By code point: cutting a surrogate pair leaves text Postgres can't store.
  return Array.from(`${prefix}${title}`).slice(0, 120).join("");
}

/**
 * A dashboard duplicate's title: "Revenue" → "Revenue (copy)", cut by code
 * point to fit the 120-character limit, as `copyTitle` cuts.
 */
export function copySuffixTitle(title: string): string {
  const suffix = " (copy)";
  return `${Array.from(title)
    .slice(0, 120 - suffix.length)
    .join("")
    .trimEnd()}${suffix}`;
}
