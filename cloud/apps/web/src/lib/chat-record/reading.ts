import type {
  AnswerReading,
  ReadingAlternative,
  ReadingCheck,
  ReadingOrigin,
  ReadingPart,
} from "@hypequery/embed/internal/ui";

import type { StoredRecordEvent, StoredTurnRecord } from "./model";
import type { Candidate, Phrase, Resolution } from "./resolver/resolve";
import { normalName } from "./resolver/text";

/**
 * The reading under an answer: the answer's query in business words,
 * part by part (measures, then dimensions, then time, then filters), each
 * with where it came from: the resolver's match, an assumption, or an
 * earlier turn. Built from the turn record alone, so it is the same on every
 * reload. Scores are for Editors only; `scores: false` leaves them out.
 */

type Query = {
  readonly measures?: readonly string[];
  readonly dimensions?: readonly string[];
  readonly filters?: readonly unknown[];
  readonly orderBy?: readonly { readonly field: string; readonly direction: string }[];
  readonly having?: readonly { readonly measure: string }[];
  readonly transforms?: readonly unknown[];
  readonly by?: string;
};

type InterpretationBody = {
  readonly phrases?: readonly {
    readonly phrase: string;
    readonly candidate: string | null;
    readonly reason?: string;
  }[];
  readonly assumptions?: readonly {
    readonly part: string;
    readonly value: string;
    readonly source: string;
    readonly turn?: number;
  }[];
  readonly carriedFrom?: readonly { readonly part: string; readonly turn: number }[];
};

type Comparison = {
  readonly operator?: string;
  readonly left?: { readonly name?: string };
  readonly right?: { readonly value?: unknown };
};

const OPERATORS: Record<string, string> = {
  eq: "=",
  neq: "≠",
  gt: ">",
  gte: "≥",
  lt: "<",
  lte: "≤",
  in: "in",
  notIn: "not in",
  between: "between",
  isNull: "is not set",
  isNotNull: "is set",
};

const MATCHED_BY: Record<string, string> = {
  term: "glossary term",
  kpi: "KPI",
  synonym: "synonym",
  label: "label",
  name: "field name",
  normalised: "close match",
  description: "description words",
  verified: "a verified answer",
};

const SOURCES: Record<string, string> = {
  datasetDefault: "dataset default",
  conventions: "your business context's conventions",
  model: "the assistant's choice",
  earlierTurn: "your earlier question",
};

/** Matches a person wrote (Defined) against matches read from the question's words (Inferred). */
const DEFINED_BY: ReadonlySet<string> = new Set(["term", "kpi", "synonym", "label", "verified"]);

/** The match score as a badge: the thresholds the resolver's labels use. */
export function confidenceOf(score: number | undefined, twoReadings = false) {
  if (score === undefined) return undefined;
  const level = score >= 80 ? "high" : score >= 50 ? "medium" : "low";
  return twoReadings && level === "high" ? "medium" : level;
}

const humanize = (name: string) => {
  const words = name.replace(/[_.]+/g, " ").trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : name;
};

function literal(value: unknown): string {
  if (value && typeof value === "object" && "$hypequery" in value) {
    const values = (value as { $hypequery: { values?: readonly unknown[] } }).$hypequery.values;
    return (values ?? []).map(literal).join(", ");
  }
  if (Array.isArray(value)) return value.map(literal).join(", ");
  return typeof value === "string" ? value : String(value);
}

const bodyOf = <T>(event: StoredRecordEvent | undefined) => event?.body as T | undefined;

/** The earlier user message (1-based, as the model counts) as the thread's turn index. */
function turnOf(record: StoredTurnRecord, message: number) {
  const window = record.context.history?.turnsInWindow ?? [];
  return window[message - 1] ?? message - 1;
}

/** Swaps one field for another in a query, or null when a calculation names it. */
function swapped(query: Query, from: string, to: string): Query | null {
  if (JSON.stringify(query.transforms ?? []).includes(`"${from}"`)) return null;
  const swap = (names?: readonly string[]) => names?.map((name) => (name === from ? to : name));
  return {
    ...query,
    ...(query.measures ? { measures: swap(query.measures) } : {}),
    ...(query.dimensions ? { dimensions: swap(query.dimensions) } : {}),
    ...(query.orderBy
      ? {
          orderBy: query.orderBy.map((order) =>
            order.field === from ? { ...order, field: to } : order,
          ),
        }
      : {}),
    ...(query.having
      ? {
          having: query.having.map((condition) =>
            condition.measure === from ? { ...condition, measure: to } : condition,
          ),
        }
      : {}),
  };
}

/** The year a time bound stands for, when the question names it as a word. */
function questionYear(filter: Comparison, question: string): string | undefined {
  const value = filter.right && "value" in filter.right ? filter.right.value : undefined;
  const bounds = Array.isArray(value) ? value : [value];
  const years = bounds.flatMap((bound) => {
    const match = typeof bound === "string" ? /^(\d{4})-(\d{2})-(\d{2})/.exec(bound) : null;
    if (!match) return [];
    const year = Number(match[1]);
    // `< 2026-01-01` ends 2025; `≥ 2024-01-01` starts 2024.
    const exclusiveStart = filter.operator === "lt" && match[2] === "01" && match[3] === "01";
    return [String(exclusiveStart ? year - 1 : year)];
  });
  const words = new Set(question.match(/\b\d{4}\b/g) ?? []);
  return years.find((year) => words.has(year));
}

export function readingOf(
  record: StoredTurnRecord,
  answerId: string,
  options: { readonly scores: boolean },
): AnswerReading | null {
  const answerEvent = record.events.find(
    (event) => event.kind === "answer" && event.answerId === answerId,
  );
  const answer = bodyOf<{
    dataset: string;
    query: Query;
    chart?: { labels?: Record<string, string> };
  }>(answerEvent);
  if (!answer) return null;
  const resolution = bodyOf<{ resolution: Resolution }>(
    record.events
      .filter((event) => event.kind === "resolver" && event.seq < answerEvent!.seq)
      .at(-1),
  )?.resolution;
  const interpretationEvent = record.events.find(
    (event) =>
      event.kind === "interpretation" &&
      (event.body as { toolUseId?: string }).toolUseId === answerId,
  );
  const interpretation = bodyOf<{ interpretation?: InterpretationBody }>(
    interpretationEvent,
  )?.interpretation;
  // Nothing says how the question was read: the card keeps its plain description.
  if (!resolution && !interpretation) return null;

  const { dataset, query } = answer;
  const labels = answer.chart?.labels ?? {};
  const labelOf = (name: string) => labels[name] ?? humanize(name);
  const phrases = resolution?.phrases ?? [];
  const checksFor = (input: {
    glossary?: { term: string; meaning?: string };
    synonym?: string;
  }): ReadingCheck[] => [
    input.glossary
      ? {
          source: "glossary",
          found: true,
          detail: `${input.glossary.term}${input.glossary.meaning ? ` = ${input.glossary.meaning}` : ""}`,
        }
      : { source: "glossary", found: false },
    input.synonym
      ? { source: "field", found: true, detail: input.synonym }
      : { source: "field", found: false },
  ];
  const chosen = interpretation?.phrases ?? [];
  const scored = <T extends object>(value: T, score?: number): T =>
    options.scores && score !== undefined ? { ...value, score } : value;

  /** The candidate is the query's field, or the same dimension through a relationship. */
  const reads = (candidate: Candidate, target: string) =>
    candidate.id === target || Boolean(candidate.joinedAs?.includes(target));
  const candidateFor = (phrase: Phrase, target: string) =>
    phrase.candidates.find((candidate) => reads(candidate, target));
  const phraseFor = (target: string): { phrase: Phrase; reason?: string } | null => {
    const cited = chosen.find(
      (entry) =>
        entry.candidate === target ||
        phrases.some((found) =>
          found.candidates.some(
            (candidate) => candidate.id === entry.candidate && reads(candidate, target),
          ),
        ),
    );
    if (cited) {
      const phrase =
        phrases.find(
          (found) =>
            normalName(found.text) === normalName(cited.phrase) && candidateFor(found, target),
        ) ?? phrases.find((found) => candidateFor(found, target));
      if (phrase) return { phrase, ...(cited.reason ? { reason: cited.reason } : {}) };
    }
    const phrase = phrases.find((found) => candidateFor(found, target));
    return phrase ? { phrase } : null;
  };
  const carried = (name: string) =>
    interpretation?.carriedFrom?.find(
      (entry) => entry.part === name || normalName(entry.part).includes(normalName(name)),
    );
  const assumed = (parts: readonly string[], name?: string) =>
    interpretation?.assumptions?.find(
      (entry) =>
        parts.includes(entry.part) &&
        (!name || normalName(entry.value).includes(normalName(name)) || entry.part !== "filter"),
    );

  const fieldPart = (kind: "measure" | "dimension", name: string): ReadingPart => {
    const id = `${kind}:${name}`;
    const target = `field:${dataset}.${name}`;
    const label = kind === "dimension" ? `by ${labelOf(name)}` : labelOf(name);
    const found = phraseFor(target);
    if (found) {
      const { phrase } = found;
      const candidate = candidateFor(phrase, target)!;
      const alternatives: ReadingAlternative[] = phrase.candidates
        .filter(
          (entry) =>
            entry.id !== target &&
            entry.kind === "field" &&
            entry.dataset === dataset &&
            (entry.fieldKind === kind || (kind === "dimension" && entry.fieldKind === "filter")),
        )
        .flatMap((entry) => {
          const next = swapped(query, name, entry.field!);
          return next
            ? [
                scored(
                  {
                    id: entry.id,
                    label: entry.label,
                    detail: `${dataset}.${entry.field} · ${MATCHED_BY[entry.matchedBy] ?? entry.matchedBy}`,
                    query: next as unknown as NonNullable<ReadingAlternative["query"]>,
                  },
                  entry.score,
                ),
              ]
            : [];
        });
      const twoReadings = phrase.label === "Two readings";
      const definedBy = DEFINED_BY.has(candidate.matchedBy);
      const origin: ReadingOrigin = definedBy ? "defined" : "inferred";
      const confidence = confidenceOf(candidate.score, twoReadings);
      return scored(
        {
          id,
          kind,
          label,
          origin,
          field: `${dataset}.${name}`,
          ...(candidate.id !== target && candidate.dataset && candidate.field
            ? { home: `${candidate.dataset}.${candidate.field}` }
            : {}),
          ...(confidence ? { confidence } : {}),
          checks: checksFor({
            ...(candidate.glossary
              ? {
                  glossary: {
                    term: candidate.glossary.term,
                    ...(candidate.glossary.meaning ? { meaning: candidate.glossary.meaning } : {}),
                  },
                }
              : {}),
            ...(candidate.matchedBy === "synonym" || candidate.matchedBy === "label"
              ? {
                  synonym: `${MATCHED_BY[candidate.matchedBy]} “${candidate.matched}” on ${dataset}.${name}`,
                }
              : {}),
          }),
          phrase: phrase.text,
          state: twoReadings ? "two-readings" : "plain",
          labelText: phrase.label,
          matched: `${MATCHED_BY[candidate.matchedBy] ?? candidate.matchedBy} “${candidate.matched}” on ${dataset}.${name}`,
          ...(candidate.glossary
            ? {
                glossary: {
                  term: candidate.glossary.term,
                  ...(candidate.glossary.meaning ? { meaning: candidate.glossary.meaning } : {}),
                },
              }
            : {}),
          ...(candidate.measureConfidence
            ? { measureConfidence: candidate.measureConfidence }
            : {}),
          ...(found.reason ? { reason: found.reason } : {}),
          ...(candidate.settled?.number === undefined
            ? {}
            : { correction: candidate.settled.number }),
          ...(candidate.settled
            ? { verified: candidate.settled.source, verifiedId: candidate.settled.id }
            : {}),
          ...(alternatives.length ? { alternatives } : {}),
        },
        candidate.score,
      );
    }
    const from = carried(name);
    if (from)
      return {
        id,
        kind,
        label,
        state: "carried",
        origin: "earlier",
        field: `${dataset}.${name}`,
        labelText: "Carried over",
        carriedFrom: turnOf(record, from.turn),
        source: SOURCES.earlierTurn!,
      };
    const assumption = assumed([kind, "dataset"], name);
    return {
      id,
      kind,
      label,
      origin: assumption?.source === "conventions" ? "defined" : "default",
      field: `${dataset}.${name}`,
      state: "assumed",
      labelText: "Assumed",
      source: SOURCES[assumption?.source ?? "model"] ?? "the assistant's choice",
    };
  };

  const parts: ReadingPart[] = [
    ...(query.measures ?? []).map((name) => fieldPart("measure", name)),
    ...(query.dimensions ?? []).map((name) => fieldPart("dimension", name)),
  ];
  if (query.by) {
    const grain = resolution?.time.find((phrase) => phrase.kind === "grain");
    // "2025 compared to 2024" asks for years side by side, as "by year" would.
    const years = new Set(resolution?.question.match(/\b(?:19|20)\d{2}\b/g) ?? []);
    const asked = Boolean(grain) || (query.by === "year" && years.size >= 2);
    const assumption = assumed(["grain"]);
    parts.push(
      asked
        ? {
            id: "grain",
            kind: "time",
            label: `by ${query.by}`,
            state: "plain",
            labelText: "Asked",
            phrase: grain ? grain.text : [...years].join(", "),
          }
        : {
            id: "grain",
            kind: "time",
            label: `by ${query.by}`,
            state: "assumed",
            labelText: "Assumed",
            source: SOURCES[assumption?.source ?? "model"] ?? "the assistant's choice",
          },
    );
  }
  (query.filters ?? []).forEach((raw, index) => {
    const filter = raw as Comparison;
    const name = filter.left?.name ?? "";
    const value = filter.right && "value" in filter.right ? ` ${literal(filter.right.value)}` : "";
    const label =
      `${labelOf(name)} ${OPERATORS[filter.operator ?? ""] ?? filter.operator ?? ""}${value}`.trim();
    const id = `filter:${index}`;
    const from = carried(name);
    if (from) {
      parts.push({
        id,
        kind: "filter",
        label,
        state: "carried",
        labelText: "Carried over",
        carriedFrom: turnOf(record, from.turn),
        source: SOURCES.earlierTurn!,
      });
      return;
    }
    const assumption = assumed(["filter", "timeRange"], name);
    // Asked: the question names the value ("EU"), or a range when the filter is on time.
    const question = normalName(resolution?.question ?? "");
    const values = filter.right && "value" in filter.right ? literal(filter.right.value) : "";
    const valueAsked =
      values !== "" &&
      values.split(", ").some((each) => each.length > 1 && question.includes(normalName(each)));
    const onTime = /date|time|_at$|day|month|year|period/i.test(name);
    // The question names a range ("last month", "in 2025"): a filter on time is what was
    // asked, whatever else the model noted about time. It used to be shown as a default
    // whenever the model recorded any timeRange assumption beside it.
    const range = onTime ? resolution?.time.find((phrase) => phrase.kind === "range") : undefined;
    // A bound on a time field whose year the question names: "in 2025 … compared to 2024"
    // reads as booked_at ≥ 2024-01-01 and < 2026-01-01, and an exclusive end at the start of
    // a year belongs to the year before.
    const year = onTime ? questionYear(filter, resolution?.question ?? "") : undefined;
    if (valueAsked || year || range) {
      parts.push({
        id,
        kind: "filter",
        label,
        state: "plain",
        labelText: "Asked",
        // The words it came from, for "Your words".
        ...(year ? { phrase: year } : range ? { phrase: range.text } : {}),
      });
      return;
    }
    parts.push({
      id,
      kind: "filter",
      label,
      state: "assumed",
      labelText: "Assumed",
      source: SOURCES[assumption?.source ?? "model"] ?? "the assistant's choice",
    });
  });
  // What the model assumed that no query part shows, e.g. "all time" or a row limit.
  const filterAssumed = parts.some((part) => part.kind === "filter" && part.state === "assumed");
  for (const [index, assumption] of (interpretation?.assumptions ?? []).entries()) {
    const shown =
      assumption.part === "timeRange"
        ? filterAssumed
        : assumption.part !== "limit" && assumption.part !== "sort";
    if (shown) continue;
    parts.push({
      id: `assumption:${index}`,
      kind: "time",
      label: assumption.value,
      state: "assumed",
      labelText: "Assumed",
      source: SOURCES[assumption.source] ?? assumption.source,
      ...(assumption.source === "earlierTurn" && assumption.turn
        ? { carriedFrom: turnOf(record, assumption.turn) }
        : {}),
    });
  }

  const queries = record.events.filter((event) => event.kind === "query.attempt").length;
  const twoReadings = parts.filter((part) => part.state === "two-readings");
  const assumedCount = parts.filter((part) => part.state === "assumed").length;
  const carriedCount = parts.filter((part) => part.state === "carried").length;
  const summary = [
    dataset,
    `${queries} ${queries === 1 ? "query" : "queries"}`,
    ...twoReadings.map((part) => `Two readings for “${part.phrase ?? part.label}”`),
    ...(assumedCount
      ? [`${assumedCount} ${assumedCount === 1 ? "assumption" : "assumptions"}`]
      : []),
    ...(carriedCount
      ? [`${carriedCount} ${carriedCount === 1 ? "part" : "parts"} carried over`]
      : []),
  ].join(" · ");
  // Grain, filters and assumptions: their origin follows from their state.
  const withOrigin = parts.map((part): ReadingPart => {
    if (part.origin) return part;
    const origin: ReadingOrigin =
      part.state === "carried"
        ? "earlier"
        : part.state === "assumed"
          ? part.source === SOURCES.conventions
            ? "defined"
            : "default"
          : "inferred";
    return { ...part, origin };
  });
  const question = record.context.question ?? resolution?.question;
  return {
    parts: withOrigin,
    summary,
    dataset,
    ...(question ? { question } : {}),
    alsoRead: {
      businessContext: Boolean(record.context.businessContext),
      earlierTurns: record.context.history?.turnsInWindow.length ?? 0,
    },
    weak: twoReadings.length > 0 || assumedCount > 0 || carriedCount > 0,
    ...(interpretationEvent
      ? { interpretation: (interpretationEvent.body as { status?: string }).status ?? "valid" }
      : {}),
  };
}
