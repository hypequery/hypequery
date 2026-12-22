import {
  isEmptyProtocolBusinessContext,
  prepareProtocolBusinessContext,
  validateProtocolBusinessContext,
  type ProtocolBusinessContext,
} from "@hypequery/protocol";
import type { BusinessProfile } from "./business-profile";

/**
 * The app's editable business profile and the business context a release
 * carries (`business-context.json`, hypequery/hypequery#957) are the same
 * facts in two shapes: the profile is a draft's working copy, the protocol
 * document is what a publish freezes with the contract.
 */

const optionalText = (value: string | undefined) => {
  const text = value?.trim();
  return text ? text : undefined;
};

const optionalList = (values: readonly string[] | undefined) => {
  const items = values?.map((value) => value.trim()).filter(Boolean);
  return items?.length ? items : undefined;
};

/**
 * The profile as the release document, or undefined when it says nothing, so
 * a release without context stays a version 1 bundle. Throws Core's
 * `ProtocolBusinessContextError` (naming the path) for a profile Core would
 * refuse, such as a glossary term defined twice.
 */
export function businessProfileToProtocolContext(
  profile: BusinessProfile,
): ProtocolBusinessContext | undefined {
  const kpis = profile.kpis?.map((entry) => ({
    name: entry.name.trim(),
    definition: entry.definition.trim(),
  }));
  const glossary = profile.glossary?.map((entry) => ({
    term: entry.term.trim(),
    meaning: entry.meaning.trim(),
  }));
  const context = validateProtocolBusinessContext({
    kind: "hypequery-business-context",
    version: 1,
    summary: optionalText(profile.summary),
    industry: optionalText(profile.industry),
    businessModel: optionalText(profile.businessModel),
    customers: optionalText(profile.customers),
    audience: optionalText(profile.audience),
    goals: optionalList(profile.goals),
    kpis: kpis?.length ? kpis : undefined,
    glossary: glossary?.length ? glossary : undefined,
    conventions: optionalText(profile.conventions),
    caveats: optionalList(profile.caveats),
  });
  return isEmptyProtocolBusinessContext(context) ? undefined : context;
}

/**
 * The identity of the `business-context.json` a publish of this profile writes
 * (the manifest's `businessContext.identity`): null when it writes none, and
 * undefined for a profile Core refuses. Canonical, so blank fields and
 * surrounding whitespace never change it, and two profiles share an identity
 * exactly when they would publish the same document.
 */
export function businessContextIdentity(
  profile: BusinessProfile | null | undefined,
): string | null | undefined {
  try {
    const document = businessProfileToProtocolContext(profile ?? {});
    return document ? prepareProtocolBusinessContext(document).identity : null;
  } catch {
    return undefined;
  }
}

/** A release's context as a profile, for the assistant and the documents; empty when it has none. */
export function protocolContextToBusinessProfile(
  context: ProtocolBusinessContext | undefined,
): BusinessProfile {
  if (!context) return {};
  return {
    ...(context.summary ? { summary: context.summary } : {}),
    ...(context.industry ? { industry: context.industry } : {}),
    ...(context.businessModel ? { businessModel: context.businessModel } : {}),
    ...(context.customers ? { customers: context.customers } : {}),
    ...(context.audience ? { audience: context.audience } : {}),
    ...(context.goals ? { goals: [...context.goals] } : {}),
    ...(context.kpis ? { kpis: context.kpis.map((entry) => ({ ...entry })) } : {}),
    ...(context.glossary ? { glossary: context.glossary.map((entry) => ({ ...entry })) } : {}),
    ...(context.conventions ? { conventions: context.conventions } : {}),
    ...(context.caveats ? { caveats: [...context.caveats] } : {}),
  };
}
