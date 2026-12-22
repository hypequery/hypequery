import { createHash } from "node:crypto";

/**
 * The ledger's pseudonym for an end user. The subject is the
 * customer's identifier and billing evidence outlives the resources it names,
 * so only a domain-separated digest is kept. It is scoped to project and
 * tenant: subjects are only unique within a tenant, and the same person in two
 * projects is counted as two end users, as their grants are.
 */
export function usageSubjectHash(
  projectId: string,
  tenantKey: string | null | undefined,
  subject: string,
): string {
  return createHash("sha256")
    .update(`hypequery:usage-subject:v1\0${projectId}\0${tenantKey ?? ""}\0${subject}`)
    .digest("hex");
}
