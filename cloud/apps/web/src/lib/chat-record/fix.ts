import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import { z } from "zod";

import type { BusinessProfile } from "@/lib/semantic-draft/draft/business-profile";
import { datasetAllowedFilters, withAllowedFilters } from "@/lib/contracts";

/**
 * Directing a fix. The diagnose step classifies why a flagged step
 * was wrong and, where a change would help, says what it is.
 * Every change is reviewed in a draft: a definition or a correction to what a
 * word means is a glossary or field fix, and a team preference about how to
 * answer is a convention in the business context.
 */

export const CAUSES = [
  "glossary-missing",
  "glossary-wrong",
  "field-metadata-thin",
  "model-gap",
  "definition-disagreement",
  "team-preference",
  "session-carry-over",
  "one-off",
  "no-change",
] as const;
export type Cause = (typeof CAUSES)[number];

export const CAUSE_LABELS: Record<Cause, string> = {
  "glossary-missing": "Glossary missing or ambiguous",
  "glossary-wrong": "Glossary wrong",
  "field-metadata-thin": "Field metadata thin",
  "model-gap": "Model gap",
  "definition-disagreement": "Definition disagreement",
  "team-preference": "Team preference",
  "session-carry-over": "Session carry-over",
  "one-off": "One-off",
  "no-change": "No change needed",
};

const text = (max: number) => z.string().trim().min(1).max(max);
const name = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/);
const qualified = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}\.[A-Za-z_][A-Za-z0-9_]{0,127}$/);

/** What a fix changes, by where it lands. */
export const fixSchema = z.discriminatedUnion("target", [
  z
    .object({
      target: z.literal("glossary"),
      term: text(120),
      meaning: text(1_000),
      /** The field the term means, `dataset.field`: the answer re-runs on it. */
      field: qualified.optional(),
    })
    .strict(),
  z
    .object({
      target: z.literal("field-metadata"),
      dataset: name,
      field: name,
      /** Synonyms to add; existing ones stay. */
      synonyms: z.array(text(80)).max(10).optional(),
      label: text(120).optional(),
      description: text(1_000).optional(),
    })
    .strict(),
  z
    .object({
      target: z.literal("model"),
      /** The change, for the draft's assistant: a new or changed measure, filter or join. */
      request: text(2_000),
      /** An existing field that answers it now, `dataset.field`, if one does. */
      field: qualified.optional(),
    })
    .strict(),
  z
    .object({
      target: z.literal("convention"),
      /** How the team wants answers, e.g. "Use fiscal quarters (starting February)". */
      text: text(400),
    })
    .strict(),
  z
    .object({
      target: z.literal("none"),
      /** What to ask again, for Re-answer. */
      guidance: text(1_000).optional(),
    })
    .strict(),
]);
export type Fix = z.infer<typeof fixSchema>;

export const diagnosisSchema = z
  .object({
    causes: z
      .array(
        z
          .object({
            cause: z.enum(CAUSES),
            evidence: text(600),
            /** The reading part at fault, e.g. `measure:gross_revenue`. */
            nodeId: z.string().max(200).optional(),
            fix: fixSchema.optional(),
          })
          .strict(),
      )
      .min(1)
      .max(4),
  })
  .strict();
export type Diagnosis = z.infer<typeof diagnosisSchema>;

/** The causes an app draft can fix; the rest are a re-answer or nothing. */
export const DRAFT_CAUSES: ReadonlySet<Cause> = new Set([
  "glossary-missing",
  "glossary-wrong",
  "field-metadata-thin",
  "model-gap",
  "definition-disagreement",
  "team-preference",
]);

/** The field a fix points a reading at, `dataset.field`, when it names one. */
export function fixField(fix: Fix): { dataset: string; field: string } | null {
  const qualifiedName =
    fix.target === "glossary" || fix.target === "model"
      ? fix.field
      : fix.target === "field-metadata"
        ? `${fix.dataset}.${fix.field}`
        : undefined;
  if (!qualifiedName) return null;
  const [dataset, field] = qualifiedName.split(".");
  return dataset && field ? { dataset, field } : null;
}

/**
 * The business profile with a glossary or convention fix in it: the term's
 * meaning set or added, or the convention added on its own line.
 */
export function profileWithFix(profile: BusinessProfile, fix: Fix): BusinessProfile | null {
  if (fix.target === "convention") {
    const convention = fix.text.trim();
    const lines = (profile.conventions ?? "").split("\n").map((line) => line.trim());
    if (lines.some((line) => line.toLocaleLowerCase() === convention.toLocaleLowerCase()))
      return null;
    const conventions = [...lines.filter(Boolean), convention].join("\n");
    return { ...profile, conventions };
  }
  if (fix.target !== "glossary") return null;
  const key = fix.term.trim().toLocaleLowerCase();
  const field = fixField(fix);
  const meaning = field ? `${fix.meaning} Field: ${field.dataset}.${field.field}.` : fix.meaning;
  const glossary = profile.glossary ?? [];
  const found = glossary.findIndex((entry) => entry.term.trim().toLocaleLowerCase() === key);
  const next =
    found === -1
      ? [...glossary, { term: fix.term.trim(), meaning }]
      : glossary.map((entry, index) => (index === found ? { ...entry, meaning } : entry));
  return { ...profile, glossary: next };
}

type Named = { label?: string; description?: string; synonyms?: readonly string[] };

/**
 * The contract with a field-metadata fix in it: synonyms added, label or
 * description replaced, on the one field it names. A glossary fix that names
 * a field also adds the term as that field's synonym, so the resolver reads
 * the term as the field. Null when the fix changes no contract.
 */
export function contractWithFix<Contract extends ProtocolDeploymentContractAnyVersion>(
  contract: Contract,
  fix: Fix,
): Contract | null {
  const target =
    fix.target === "field-metadata"
      ? { dataset: fix.dataset, field: fix.field }
      : fix.target === "glossary"
        ? fixField(fix)
        : null;
  if (!target) return null;
  let changed = false;
  const datasets = contract.datasets.map((dataset) => {
    if (String(dataset.name) !== target.dataset) return dataset;
    const patch = <T extends { name: unknown } & Named>(fields: readonly T[]) =>
      fields.map((field) => {
        if (String(field.name) !== target.field) return field;
        changed = true;
        const synonyms = new Set(field.synonyms ?? []);
        if (fix.target === "glossary") synonyms.add(fix.term.trim().toLocaleLowerCase());
        if (fix.target === "field-metadata")
          for (const synonym of fix.synonyms ?? []) synonyms.add(synonym);
        return {
          ...field,
          ...(synonyms.size ? { synonyms: [...synonyms] } : {}),
          ...(fix.target === "field-metadata" && fix.label ? { label: fix.label } : {}),
          ...(fix.target === "field-metadata" && fix.description
            ? { description: fix.description }
            : {}),
        };
      });
    const updated = {
      ...dataset,
      measures: patch(dataset.measures as unknown as readonly ({ name: unknown } & Named)[]),
      dimensions: patch(dataset.dimensions as unknown as readonly ({ name: unknown } & Named)[]),
    } as unknown as typeof dataset;
    return withAllowedFilters(
      updated,
      patch(
        datasetAllowedFilters(dataset) as unknown as readonly ({ name: unknown } & Named)[],
      ) as never,
    );
  });
  return changed ? ({ ...contract, datasets } as Contract) : null;
}

/** The answer's query with the flagged field swapped for the fix's, or null when there is none. */
export function queryWithFix<
  Q extends {
    readonly measures?: readonly string[];
    readonly dimensions?: readonly string[];
    readonly orderBy?: readonly { readonly field: string; readonly direction: "asc" | "desc" }[];
  },
>(query: Q, dataset: string, partId: string | undefined, fix: Fix): Q | null {
  const field = fixField(fix);
  const from = partId?.match(/^(?:measure|dimension):(.+)$/)?.[1];
  if (!field || !from || field.dataset !== dataset || field.field === from) return null;
  const swap = (names?: readonly string[]) =>
    names?.map((each) => (each === from ? field.field : each));
  return {
    ...query,
    ...(query.measures ? { measures: swap(query.measures) } : {}),
    ...(query.dimensions ? { dimensions: swap(query.dimensions) } : {}),
    ...(query.orderBy
      ? {
          orderBy: query.orderBy.map((order) =>
            order.field === from ? { ...order, field: field.field } : order,
          ),
        }
      : {}),
  };
}

/** The first number in the first row, as the card's headline shows it: before → after. */
export function headline(rows: readonly Readonly<Record<string, unknown>>[], measure?: string) {
  const row = rows[0];
  if (!row) return null;
  const value =
    measure !== undefined
      ? row[measure]
      : Object.values(row).find((cell) => typeof cell === "number");
  const number =
    typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(number) ? number : null;
}

/** What the fix tray says the fix is, in one line: "Glossary · new entry". */
export function fixTargetLine(fix: Fix, profile?: BusinessProfile) {
  switch (fix.target) {
    case "glossary": {
      const exists = profile?.glossary?.some(
        (entry) => entry.term.trim().toLocaleLowerCase() === fix.term.trim().toLocaleLowerCase(),
      );
      return exists ? "Glossary · changed meaning" : "Glossary · new entry";
    }
    case "field-metadata":
      return `Field metadata · ${fix.dataset}.${fix.field}`;
    case "model":
      return "Data model · change in a draft";
    case "convention":
      return "Business context · new convention";
    default:
      return "No change · re-answer";
  }
}

/** The diff lines the tray shows, `+` for added and `~` for changed. */
export function fixDiff(fix: Fix): { readonly context: string; readonly lines: readonly string[] } {
  switch (fix.target) {
    case "glossary":
      return {
        context: "glossary",
        lines: [`+ ${fix.term} — ${fix.meaning}${fix.field ? ` Field: ${fix.field}` : ""}`],
      };
    case "field-metadata":
      return {
        context: `${fix.dataset}.${fix.field}`,
        lines: [
          ...(fix.synonyms?.length ? [`+ synonyms: ${fix.synonyms.join(", ")}`] : []),
          ...(fix.label ? [`~ label: ${fix.label}`] : []),
          ...(fix.description ? [`~ description: ${fix.description}`] : []),
        ],
      };
    case "model":
      return { context: "data model", lines: [`+ ${fix.request}`] };
    case "convention":
      return { context: "conventions", lines: [`+ ${fix.text}`] };
    default:
      return { context: "no change", lines: fix.guidance ? [fix.guidance] : [] };
  }
}
