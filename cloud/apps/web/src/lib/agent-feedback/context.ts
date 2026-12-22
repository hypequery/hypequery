/**
 * Technical context the first-party the app's form may attach. Every field is
 * separately bounded and assembled by the route; this is never a bag of
 * browser state, console output, DOM text or request bodies.
 */
export type FeedbackContext = {
  readonly route?: string;
  readonly viewport?: "small" | "medium" | "large";
  readonly build?: string;
  readonly releaseIdentity?: string;
};
