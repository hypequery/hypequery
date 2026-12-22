import { createHash } from "node:crypto";
import type { EmbedConstraint } from "@/lib/embed-tokens/constraints";
import type { AnalysisOwner } from "@/lib/analyses/store";

/**
 * A thread's end user, and the access their token gave when the thread
 * started. A stored thread holds the rows its queries returned, which
 * the model reads again on every later turn, so a thread opens only under the
 * same permission set and enforced constraints it was written under. A token
 * with narrower (or other) access sees none of those threads, and its own
 * threads start clean.
 */
export type ThreadOwner = AnalysisOwner & {
  /** `threadAccessKey` of the token's permission set and constraints. */
  readonly accessKey: string;
};

const canonical = (value: EmbedConstraint["value"]) =>
  Array.isArray(value)
    ? [...value].map((item) => JSON.stringify(item)).sort()
    : [JSON.stringify(value)];

/**
 * One key per (permission set, enforced constraints), independent of the
 * order a minter listed the constraints or an `in` list's values in. It names
 * no constraint value, so it can be stored and compared without them.
 */
export function threadAccessKey(
  permissionSetId: string,
  constraints: readonly EmbedConstraint[],
): string {
  const normal = [...constraints]
    .map((constraint) => [constraint.filter, constraint.operator, canonical(constraint.value)])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  return createHash("sha256")
    .update(JSON.stringify(["hq-embed-thread-access", 1, permissionSetId, normal]))
    .digest("base64url");
}
