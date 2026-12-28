/** Resolve staging paths in the browser; preserve relative paths during SSR. */
export function absoluteUrl(url: string) {
  return url.startsWith("/") && typeof window !== "undefined"
    ? `${window.location.origin}${url}`
    : url;
}
