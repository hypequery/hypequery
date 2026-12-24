import type { ReadingPart } from "@hypequery/embed/internal/ui";
import type { Cause, Fix } from "@/lib/chat-record/fix";

/**
 * What a step of an answer can be corrected with, and the fix each correction
 * makes. A default the question didn't ask for (a time range, a sort) is
 * corrected with a convention in the business context.
 */

export type CorrectionKind = "glossary" | "synonym" | "measure" | "convention";

export type Correcting = { readonly partId: string; readonly kind: CorrectionKind };

export const quoted = (part: ReadingPart) => (part.phrase ? `“${part.phrase}”` : part.label);

const glossaryCheck = (part: ReadingPart) =>
  part.checks?.find((check) => check.source === "glossary" && check.found);

/** What a part can be corrected with; a part carried from an earlier question has nothing. */
export function correctionsFor(part: ReadingPart): { kind: CorrectionKind; label: string }[] {
  const fieldPart = part.kind === "measure" || part.kind === "dimension";
  const origin = part.origin ?? (part.state === "assumed" ? "default" : "inferred");
  if (origin === "earlier") return [];
  if (origin === "default")
    return fieldPart
      ? [
          { kind: "glossary", label: `Add a word for ${part.label} to the glossary` },
          { kind: "synonym", label: `Add a synonym on ${part.label}` },
        ]
      : [{ kind: "convention", label: "Set a default in your business context" }];
  return [
    {
      kind: "glossary",
      label: glossaryCheck(part)
        ? "Change the glossary meaning"
        : `Add ${quoted(part)} to the glossary`,
    },
    ...(fieldPart && part.phrase
      ? [{ kind: "synonym" as const, label: `Add ${quoted(part)} as a synonym on a field` }]
      : []),
    ...(fieldPart
      ? [
          {
            kind: "measure" as const,
            label: part.kind === "measure" ? "Create a new measure" : "Create a new dimension",
          },
        ]
      : []),
  ];
}

/** What each correction's form is called. */
export const FORM_TITLES: Record<CorrectionKind, string> = {
  glossary: "Glossary entry",
  synonym: "Synonym on a field",
  measure: "New in the dataset",
  convention: "Default in your business context",
};

const CAUSES: Record<CorrectionKind, Cause> = {
  glossary: "glossary-missing",
  synonym: "field-metadata-thin",
  convention: "team-preference",
  measure: "model-gap",
};

/**
 * The fields a correction can point at, where each is defined: the chosen one
 * first, then the other readings. A field the query reaches through a
 * relationship (`events.account.plan`) is offered where it lives (`accounts.plan`).
 */
export function fieldsFor(part: ReadingPart) {
  const chosen = part.home ?? part.field;
  const fields = [
    ...(chosen && chosen.split(".").length === 2 ? [chosen] : []),
    ...(part.alternatives ?? []).flatMap((alternative) =>
      alternative.id.startsWith("field:") ? [alternative.id.slice("field:".length)] : [],
    ),
  ];
  return [...new Set(fields)];
}

/** The glossary entry a part was read with; its meaning may contain " = " too. */
export function glossaryEntryOf(part: ReadingPart) {
  const detail = glossaryCheck(part)?.detail;
  if (!detail) return null;
  const at = detail.indexOf(" = ");
  return at === -1
    ? { term: detail, meaning: "" }
    : { term: detail.slice(0, at), meaning: detail.slice(at + 3) };
}

/** Why the answer was wrong, going by how it is being corrected. */
export const causeOf = (kind: CorrectionKind, part: ReadingPart): Cause =>
  kind === "glossary" && glossaryCheck(part) ? "glossary-wrong" : CAUSES[kind];

export type CorrectionValues = {
  readonly term: string;
  readonly meaning: string;
  /** `dataset.field`; "" when the part has none to point at. */
  readonly field: string;
  readonly synonym: string;
  readonly text: string;
  readonly name: string;
};

/** What the form starts with, from how the part was read. */
export function initialValues(part: ReadingPart): CorrectionValues {
  const entry = glossaryEntryOf(part);
  const phrase = part.phrase ?? "";
  return {
    term: entry?.term || phrase,
    meaning: entry?.meaning ?? "",
    field: fieldsFor(part)[0] ?? "",
    synonym: phrase,
    text: "",
    name: phrase,
  };
}

/** The fix a filled-in form makes. Throws with what is still missing. */
export function fixFrom(
  kind: CorrectionKind,
  values: CorrectionValues,
  part: ReadingPart,
  dataset: string,
): Fix {
  const text = values.text.trim();
  switch (kind) {
    case "glossary": {
      const term = values.term.trim();
      const meaning = values.meaning.trim();
      if (!term || !meaning) throw new Error("Say what the term means.");
      return {
        target: "glossary",
        term,
        meaning,
        ...(values.field ? { field: values.field } : {}),
      };
    }
    case "synonym": {
      const [fieldDataset, ...rest] = values.field.split(".");
      const field = rest.join(".");
      const synonym = values.synonym.trim();
      if (!fieldDataset || !field || !synonym) throw new Error("Pick a field and a synonym.");
      return { target: "field-metadata", dataset: fieldDataset, field, synonyms: [synonym] };
    }
    case "convention":
      if (!text) throw new Error("Say what the default should be.");
      return { target: "convention", text };
    case "measure": {
      const name = values.name.trim();
      if (!name || !text) throw new Error("Name it and say how it's calculated.");
      const what = part.kind === "measure" ? "measure" : "field";
      const answers = part.phrase ? ` It should answer questions about “${part.phrase}”.` : "";
      return {
        target: "model",
        request: `Add a ${what} “${name}” to the ${dataset} dataset: ${text}${answers}`,
      };
    }
  }
}
