import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import { glossaryEntries } from "./documents";
import type { BusinessProfile } from "../draft/business-profile";

/** The model documents the assistant writes to while it drafts. */
export type DraftDocument = "business" | "glossary";

export const DOCUMENT_LABELS: Readonly<Record<DraftDocument, string>> = {
  business: "Business context",
  glossary: "Glossary",
};

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Which documents a business-profile edit wrote: glossary terms, or anything else. */
export function profileDocuments(
  /** Absent on a draft that never had a business profile. */
  before: BusinessProfile | undefined,
  after: BusinessProfile,
): DraftDocument[] {
  const { glossary: termsBefore, ...restBefore } = before ?? {};
  const { glossary: termsAfter, ...restAfter } = after;
  return [
    ...(same(restBefore, restAfter) ? [] : (["business"] as const)),
    ...(same(termsBefore ?? [], termsAfter ?? []) ? [] : (["glossary"] as const)),
  ];
}

/**
 * The glossary also lists every field by its label, description and synonyms,
 * so editing those in the model writes to it too.
 */
export function glossaryChanged(
  before: ProtocolDeploymentContractAnyVersion,
  after: ProtocolDeploymentContractAnyVersion,
) {
  const fieldsOnly = {} as BusinessProfile;
  return !same(
    glossaryEntries(fieldsOnly, before.datasets),
    glossaryEntries(fieldsOnly, after.datasets),
  );
}
