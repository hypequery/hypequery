import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";

import type { BusinessProfile } from "@/lib/semantic-draft/draft/business-profile";
import { glossaryEntries } from "@/lib/semantic-draft/documents/documents";
import type { OnboardingEntry } from "@/lib/semantic-draft/ledger/ledger";
import { ledgerMeasureConfidence } from "@/lib/semantic-draft/ledger/measure-confidence-ledger";
import { contentStems, normalName, stemmed } from "./text";
import { datasetAllowedFilters } from "@/lib/contracts";

export type FieldKind = "measure" | "dimension" | "filter";
export type MeasureConfidence = "high" | "medium" | "low";

/** How a name matched, strongest first. */
export type MatchedBy =
  "term" | "kpi" | "verified" | "synonym" | "label" | "name" | "normalised" | "description";

/** What a phrase can read as: a field, a dataset, or a glossary term that names no field. */
export type ResolverTarget = {
  /** Stable within a release: `field:orders.gross_revenue`, `dataset:orders`, `glossary:revenue`. */
  readonly id: string;
  readonly kind: "field" | "dataset" | "glossary";
  readonly dataset?: string;
  readonly field?: string;
  readonly fieldKind?: FieldKind;
  /** What a member reads: the field's label, the dataset's name, the term. */
  readonly label: string;
  readonly description?: string;
  readonly confidence?: MeasureConfidence;
  /** Content words of the description or meaning, stemmed, for word overlap. */
  readonly words: ReadonlySet<string>;
  /**
   * The same dimension as other datasets query it, through a relationship:
   * `field:events.account.plan` for `field:accounts.plan`.
   */
  readonly joinedAs?: readonly string[];
};

/** A glossary term or KPI from the business profile, and the fields it names. */
export type GlossaryTerm = {
  readonly term: string;
  readonly meanings: readonly string[];
  readonly kpi: boolean;
  /** Two or more meanings: `glossaryEntries` marks it ambiguous. */
  readonly ambiguous: boolean;
  /** Target ids of the fields the term names. */
  readonly fields: readonly string[];
};

/**
 * One pin of an active verified answer: a correction whose fix
 * shipped, an Editor's confirmation, or one added by hand. It backs
 * `phrase` → `target` for questions close to `question`, through the
 * resolver's one `verified` matcher.
 */
export type SettledReading = {
  /** The verified answer's id. */
  readonly id: string;
  readonly source: "correction" | "confirmation" | "manual";
  readonly question: string;
  readonly phrase: string;
  readonly target: string;
  /** Correction number, for "Correction #12". */
  readonly number?: number;
};

export type ResolverIndex = {
  readonly targets: ReadonlyMap<string, ResolverTarget>;
  /** Exact names (normalised): which targets they name, and how. */
  readonly names: ReadonlyMap<
    string,
    readonly { readonly target: string; readonly matchedBy: MatchedBy }[]
  >;
  /** The same names stemmed, for the normalised matcher. */
  readonly stems: ReadonlyMap<string, readonly string[]>;
  readonly glossary: ReadonlyMap<string, GlossaryTerm>;
  readonly settled: readonly (SettledReading & { readonly words: ReadonlySet<string> })[];
  /** The longest name, in words: the widest phrase worth trying. */
  readonly maxWords: number;
};

type Named = { label?: string; description?: string; synonyms?: readonly string[] };

const fieldId = (dataset: string, field: string) => `field:${dataset}.${field}`;

/** The ledger's levels as the resolver weighs them. */
const LEVELS: Readonly<Record<string, MeasureConfidence>> = {
  high: "high",
  "review-suggested": "medium",
  "needs-review": "low",
};

/**
 * The term index for one release: every measure, dimension and filter
 * by its label, name and synonyms; datasets by name; and the business
 * profile's glossary terms and KPIs, linked to the fields they name
 * (`glossaryEntries`, which leaves filters out, so filters are added here).
 * Settled readings whose fields the release no longer has are left
 * out: they are stale.
 */
export function buildResolverIndex(input: {
  readonly contract: ProtocolDeploymentContractAnyVersion | null;
  readonly profile: BusinessProfile;
  readonly ledger?: readonly OnboardingEntry[];
  readonly settled?: readonly SettledReading[];
}): ResolverIndex {
  const targets = new Map<string, ResolverTarget>();
  const names = new Map<string, { target: string; matchedBy: MatchedBy }[]>();
  const datasets = input.contract?.datasets ?? [];
  const confidence = new Map<string, MeasureConfidence>();
  try {
    for (const entry of ledgerMeasureConfidence(input.ledger ?? [], input.contract))
      confidence.set(
        fieldId(String(entry.dataset), String(entry.measure)),
        LEVELS[entry.level] ?? "low",
      );
  } catch {
    // Confidence only weights scores; an unexpected contract leaves every measure unweighted.
  }
  let maxWords = 1;
  const name = (text: string, target: string, matchedBy: MatchedBy) => {
    const key = normalName(text);
    if (!key) return;
    maxWords = Math.max(maxWords, key.split(" ").length);
    const list = names.get(key) ?? [];
    // One way per target: the strongest that names it.
    if (!list.some((entry) => entry.target === target)) list.push({ target, matchedBy });
    names.set(key, list);
  };

  for (const dataset of datasets) {
    const datasetName = String(dataset.name);
    const meta = dataset as unknown as Named;
    const datasetTarget = `dataset:${datasetName}`;
    targets.set(datasetTarget, {
      id: datasetTarget,
      kind: "dataset",
      dataset: datasetName,
      label: meta.label ?? datasetName,
      ...(dataset.description ? { description: dataset.description } : {}),
      words: contentStems(dataset.description ?? ""),
    });
    for (const synonym of meta.synonyms ?? []) name(synonym, datasetTarget, "synonym");
    if (meta.label) name(meta.label, datasetTarget, "label");
    name(datasetName, datasetTarget, "name");
    for (const [fieldKind, fields] of [
      ["measure", dataset.measures],
      ["dimension", dataset.dimensions],
      ["filter", datasetAllowedFilters(dataset)],
    ] as const) {
      for (const field of fields as readonly ({ name: unknown } & Named)[]) {
        const id = fieldId(datasetName, String(field.name));
        // A filter named after its dimension is the same field to a member.
        if (fieldKind === "filter" && targets.has(id)) continue;
        const level = fieldKind === "measure" ? confidence.get(id) : undefined;
        targets.set(id, {
          id,
          kind: "field",
          dataset: datasetName,
          field: String(field.name),
          fieldKind,
          label: field.label ?? String(field.name),
          ...(field.description ? { description: field.description } : {}),
          ...(level ? { confidence: level } : {}),
          words: contentStems(`${field.description ?? ""}`),
        });
        for (const synonym of field.synonyms ?? []) name(synonym, id, "synonym");
        if (field.label) name(field.label, id, "label");
        name(String(field.name), id, "name");
      }
    }
  }

  // A related dataset's dimensions are queried as `relationship.dimension` on the
  // dataset that has the relationship, so a phrase that names one reads either way.
  const joined = new Map<string, string[]>();
  for (const dataset of datasets)
    for (const relationship of dataset.relationships ?? []) {
      if (relationship.queryable === false) continue;
      const related = datasets.find((each) => String(each.name) === String(relationship.target));
      for (const dimension of related?.dimensions ?? []) {
        const id = fieldId(String(related!.name), String(dimension.name));
        const via = fieldId(String(dataset.name), `${relationship.name}.${dimension.name}`);
        joined.set(id, [...(joined.get(id) ?? []), via]);
      }
    }
  for (const [id, joinedAs] of joined) {
    const target = targets.get(id);
    if (target) targets.set(id, { ...target, joinedAs });
  }

  const glossary = new Map<string, GlossaryTerm>();
  const profileTerms = new Set(
    [
      ...(input.profile.glossary ?? []).map((entry) => entry.term),
      ...(input.profile.kpis ?? []).map((kpi) => kpi.name),
    ].map(normalName),
  );
  const kpis = new Set((input.profile.kpis ?? []).map((kpi) => normalName(kpi.name)));
  for (const entry of glossaryEntries(input.profile, datasets)) {
    const key = normalName(entry.term);
    // Field labels are entries too; only the profile's own terms are glossary terms.
    if (!profileTerms.has(key)) continue;
    const fields = entry.fields.map((field) => fieldId(field.dataset, field.name));
    glossary.set(key, {
      term: entry.term,
      meanings: entry.meanings,
      kpi: kpis.has(key),
      ambiguous: entry.ambiguous,
      fields,
    });
    if (fields.length === 0) {
      const id = `glossary:${key}`;
      targets.set(id, {
        id,
        kind: "glossary",
        label: entry.term,
        ...(entry.meanings[0] ? { description: entry.meanings[0] } : {}),
        words: contentStems(entry.meanings.join(" ")),
      });
      name(entry.term, id, kpis.has(key) ? "kpi" : "term");
    }
    maxWords = Math.max(maxWords, key.split(" ").length);
  }

  const stems = new Map<string, string[]>();
  for (const [key, entries] of names) {
    const stemKey = stemmed(key);
    const list = stems.get(stemKey) ?? [];
    for (const entry of entries) if (!list.includes(entry.target)) list.push(entry.target);
    stems.set(stemKey, list);
  }
  for (const key of glossary.keys()) {
    const stemKey = stemmed(key);
    if (!stems.has(stemKey)) stems.set(stemKey, []);
  }

  const settled = (input.settled ?? [])
    // Stale: the release dropped the field it names.
    .filter((reading) => targets.has(reading.target))
    .map((reading) => ({ ...reading, words: contentStems(reading.question) }));

  return { targets, names, stems, glossary, settled, maxWords: Math.min(maxWords, 5) };
}

/**
 * Indexes by release and business context: a release is immutable, so an
 * entry is never stale for its key. Settled readings are part of the key
 * (their ids), so a new correction rebuilds it. Bounded, oldest out first.
 */
const CACHE_ENTRIES = 32;
const cache = new Map<string, ResolverIndex>();

export function cachedResolverIndex(key: string | null, build: () => ResolverIndex): ResolverIndex {
  if (!key) return build();
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const index = build();
  cache.set(key, index);
  while (cache.size > CACHE_ENTRIES) cache.delete(cache.keys().next().value as string);
  return index;
}
