/** The page that sent the member to this step, when it asked to have them back. */
export function requestedReturnPath() {
  if (typeof window === "undefined") return null;
  return new URLSearchParams(window.location.search).get("returnTo") === "/datasets"
    ? "/datasets"
    : null;
}
