/**
 * Matches `/v1` path segments against an operation's path template, e.g.
 * `/projects/{project}/connect-info`. Parameters match one non-empty segment;
 * everything else must be equal.
 */
export function matchOperationPath(
  template: string,
  segments: readonly string[],
): Record<string, string> | null {
  const parts = template.split("/").filter(Boolean);
  if (parts.length !== segments.length) return null;
  const params: Record<string, string> = {};
  for (const [index, part] of parts.entries()) {
    const segment = segments[index];
    if (!segment) return null;
    const name = /^\{([a-zA-Z]+)\}$/.exec(part)?.[1];
    if (name) params[name] = segment;
    else if (part !== segment) return null;
  }
  return params;
}
