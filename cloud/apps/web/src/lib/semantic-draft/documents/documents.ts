import { z } from "zod";
import type { ProtocolDeploymentDatasetAnyVersion } from "@hypequery/protocol";
import type { BusinessProfile } from "../draft/business-profile";

const text = z.string().trim().max(4000);
export const businessProfileSchema = z
  .object({
    summary: text.optional(),
    industry: text.optional(),
    businessModel: text.optional(),
    customers: text.optional(),
    audience: text.optional(),
    conventions: text.optional(),
    goals: z.array(text).max(100).optional(),
    caveats: z.array(text).max(100).optional(),
    kpis: z
      .array(z.object({ name: text.min(1), definition: text }).strict())
      .max(100)
      .optional(),
    glossary: z
      .array(z.object({ term: text.min(1), meaning: text }).strict())
      .max(100)
      .optional(),
  })
  .strict();

/** Where one of a term's definitions is written. */
export type GlossarySource =
  | { readonly from: "glossary" }
  | { readonly from: "kpi" }
  | {
      readonly from: "field";
      readonly dataset: string;
      readonly name: string;
      readonly kind: "measure" | "dimension";
    };

/**
 * Two wordings that differ only in case, spacing or a closing full stop say
 * the same thing, so they don't make a term ambiguous.
 */
export const sameMeaning = (meaning: string) =>
  meaning
    .trim()
    .toLocaleLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[.\s]+$/, "");

/** A glossary is always rebuilt from the profile and current contract. */
export function glossaryEntries(
  profile: BusinessProfile,
  datasets: readonly ProtocolDeploymentDatasetAnyVersion[],
) {
  type Entry = {
    term: string;
    /** Each distinct definition, keyed by its compared form, with every place it's written. */
    meanings: Map<string, { text: string; sources: GlossarySource[] }>;
    alsoCalled: Set<string>;
    fields: Map<string, { dataset: string; name: string; kind: "measure" | "dimension" }>;
    measures: Set<string>;
    kpi: boolean;
  };
  const terms = new Map<string, Entry>();
  const keyOf = (term: string) => term.trim().toLocaleLowerCase();
  const add = (term: string, meaning: string | undefined, source: GlossarySource) => {
    const key = keyOf(term);
    let entry = terms.get(key);
    if (!entry) {
      entry = {
        term,
        meanings: new Map(),
        alsoCalled: new Set(),
        fields: new Map(),
        measures: new Set(),
        kpi: false,
      };
      terms.set(key, entry);
    }
    const text = meaning?.trim();
    if (text) {
      const compared = sameMeaning(text);
      const known = entry.meanings.get(compared);
      if (known) known.sources.push(source);
      else entry.meanings.set(compared, { text, sources: [source] });
    }
    return entry;
  };
  for (const entry of profile.glossary ?? []) add(entry.term, entry.meaning, { from: "glossary" });
  for (const kpi of profile.kpis ?? []) add(kpi.name, kpi.definition, { from: "kpi" }).kpi = true;
  for (const dataset of datasets) {
    for (const [kind, fields] of [
      ["measure", dataset.measures],
      ["dimension", dataset.dimensions],
    ] as const) {
      for (const field of fields) {
        const link = (entry: Entry) => {
          entry.fields.set(`${dataset.name}.${field.name}`, {
            dataset: dataset.name,
            name: field.name,
            kind,
          });
          if (kind === "measure") entry.measures.add(`${dataset.name}.${field.name}`);
        };
        // One entry per field, under its business label; the name and synonyms are
        // other names for it, unless the team already defined one of them as a term.
        const primary = add(field.label ?? field.name, field.description, {
          from: "field",
          dataset: dataset.name,
          name: field.name,
          kind,
        });
        link(primary);
        for (const other of new Set([field.name, ...(field.synonyms ?? [])])) {
          if (keyOf(other) === keyOf(primary.term)) continue;
          const defined = terms.get(keyOf(other));
          if (defined) link(defined);
          else primary.alsoCalled.add(other);
        }
      }
    }
  }
  return [...terms.values()]
    .sort((a, b) => a.term.localeCompare(b.term))
    .map((entry) => ({
      term: entry.term,
      meanings: [...entry.meanings.values()].map((meaning) => meaning.text),
      /** Each distinct definition and where it's written, to choose between when ambiguous. */
      definitions: [...entry.meanings.values()],
      alsoCalled: [...entry.alsoCalled],
      fields: [...entry.fields.values()],
      kpi: entry.kpi,
      // A KPI needs a measure; any other term is defined by the field that implements it.
      undefined: entry.kpi ? entry.measures.size === 0 : entry.fields.size === 0,
      ambiguous: entry.meanings.size > 1,
    }));
}
