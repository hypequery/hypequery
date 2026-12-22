/**
 * The app's cookies stay host-only on app.hypequery.com. Customer gateways
 * are served on *.hypequery.app subdomains (decision 0007), so a cookie with a
 * Domain attribute could reach hosts the app does not control.
 *
 * Returns what is wrong with one Set-Cookie value, so a test can check every
 * cookie a response sets. `secure` says whether the cookie must carry Secure
 * (always in production).
 */
export function hostOnlyCookieProblems(setCookie: string, { secure }: { secure: boolean }) {
  const [pair = "", ...rest] = setCookie.split(";");
  const name = pair.split("=")[0]!.trim();
  const attributes = new Map(
    rest.map((part) => {
      const [key = "", ...value] = part.split("=");
      return [key.trim().toLowerCase(), value.join("=").trim()] as const;
    }),
  );
  const problems: string[] = [];
  if (attributes.has("domain")) problems.push(`${name} sets Domain=${attributes.get("domain")}`);
  if (!attributes.has("httponly")) problems.push(`${name} is not HttpOnly`);
  if (!["lax", "strict"].includes(attributes.get("samesite")?.toLowerCase() ?? "")) {
    problems.push(`${name} is not SameSite=Lax or Strict`);
  }
  if (attributes.get("path") !== "/") problems.push(`${name} is not Path=/`);
  if (secure && !attributes.has("secure")) problems.push(`${name} is not Secure`);
  return problems;
}
