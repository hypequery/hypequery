import type { ProtocolBusinessContext } from "@hypequery/protocol";
import { prepareAuthoredContract } from "@/lib/contracts";
import { businessProfileToProtocolContext } from "@/lib/semantic-draft/draft/business-context";
import type { BusinessProfile } from "@/lib/semantic-draft/draft/business-profile";

const json = (value: unknown) => JSON.stringify(value, null, 2);

/**
 * The contract and its business context through `defineCloudPublication`, so
 * `hypequery deploy` publishes the same context the app would. The context is in
 * its authored form (the function adds the document header back); the
 * contract stays data, typed by a cast because its identifiers are branded.
 */
function publicationWithContext(contract: unknown, context: ProtocolBusinessContext) {
  const authored = Object.fromEntries(
    Object.entries(context).filter(([key]) => key !== "kind" && key !== "version"),
  );
  return [
    'import { defineCloudPublication, type CloudPublicationOptions } from "@hypequery/datasets";',
    "",
    `const deployment = ${json(contract)} as const;`,
    "",
    "export const cloud = defineCloudPublication({",
    '  deployment: deployment as unknown as CloudPublicationOptions["deployment"],',
    `  businessContext: ${json(authored).replaceAll("\n", "\n  ")},`,
    "});",
  ];
}

/**
 * An app-authored model exports its declarative contract, never invented
 * original source, and its business profile beside it when it has one.
 */
export function exportCloudPublication(contract: unknown, businessProfile: BusinessProfile = {}) {
  const prepared = prepareAuthoredContract(contract);
  if (prepared.contract.datasets.length === 0) throw new Error("Add a dataset before exporting.");
  const context = businessProfileToProtocolContext(businessProfile);
  return {
    identity: prepared.identity,
    source: [
      "// Exported from hypequery. Edit this publication in your repository.",
      "// ClickHouse connection credentials stay in hypequery and are not exported.",
      ...(context
        ? publicationWithContext(prepared.contract, context)
        : [`export const cloud = ${json(prepared.contract)} as const;`]),
      "",
    ].join("\n"),
  };
}
