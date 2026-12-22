export type SearchParams = Record<string, string | string[] | undefined>;

/** The OAuth query Better Auth sent the browser with, re-serialised as it arrived. */
export function oauthQueryFrom(params: SearchParams): string {
  const query = new URLSearchParams();
  for (const [key, values] of Object.entries(params)) {
    if (typeof values === "string") query.append(key, values);
    else if (Array.isArray(values)) for (const value of values) query.append(key, value);
  }
  return query.toString();
}
