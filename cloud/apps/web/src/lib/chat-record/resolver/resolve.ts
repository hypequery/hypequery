import type { MatchedBy, ResolverIndex, ResolverTarget, SettledReading } from "./index";
import { contentStems, normalName, overlap, similarity, STOPWORDS, stem, tokenize } from "./text";

/** Bumped when matching or scoring changes, so a record says which resolver read it. */
export const RESOLVER_VERSION = 1;

/** How strong each matcher is, before confidence and ambiguity. */
const STRENGTH: Readonly<Record<MatchedBy, number>> = {
  term: 100,
  kpi: 100,
  verified: 98,
  synonym: 94,
  label: 92,
  name: 88,
  normalised: 76,
  description: 50,
};

/** The ledger's confidence in a measure, as a multiplier. */
const CONFIDENCE = { high: 1, medium: 0.85, low: 0.6 } as const;

/** Taken off the top candidate when the reading is in doubt. */
const AMBIGUITY_PENALTY = 10;
/** A runner-up this close makes two readings. */
const CLOSE_RUNNER_UP = 10;
/** Questions at least this alike share a settled reading (word Jaccard). */
const SETTLED_SIMILARITY = 0.5;

export type Label =
  "Glossary term" | "Synonym" | "Close match" | "Two readings" | "Assumed" | "Verified";

export type Candidate = {
  /** The target's id; `run_query`'s interpretation cites it. */
  readonly id: string;
  readonly kind: ResolverTarget["kind"];
  readonly dataset?: string;
  readonly field?: string;
  readonly fieldKind?: ResolverTarget["fieldKind"];
  readonly label: string;
  readonly matchedBy: MatchedBy;
  /** The words of the phrase or name that matched, for "matched the synonym ARR". */
  readonly matched: string;
  /** 0–100 match score: never shown as confidence. */
  readonly score: number;
  readonly measureConfidence?: ResolverTarget["confidence"];
  /** The same dimension through a relationship, e.g. `field:events.account.plan`. */
  readonly joinedAs?: readonly string[];
  /** The profile's term behind the match, and its meanings. */
  readonly glossary?: {
    readonly term: string;
    readonly meaning?: string;
    readonly ambiguous: boolean;
  };
  /** The settled reading behind it. */
  readonly settled?: {
    readonly id: string;
    readonly source: SettledReading["source"];
    readonly number?: number;
  };
};

export type Phrase = {
  readonly id: string;
  readonly text: string;
  readonly span: readonly [number, number];
  /** Ranked, best first; at most three. */
  readonly candidates: readonly Candidate[];
  readonly label: Label;
  /** The glossary has the phrase as a term (or a KPI). */
  readonly inGlossary: boolean;
  readonly ambiguous: boolean;
};

/** Words about time: what range or grain the question asks for, if any. */
export type TimePhrase = {
  readonly text: string;
  readonly span: readonly [number, number];
  readonly kind: "range" | "grain";
};

export type Resolution = {
  readonly version: number;
  readonly question: string;
  readonly phrases: readonly Phrase[];
  readonly time: readonly TimePhrase[];
  /** Content words nothing matched. */
  readonly unmatched: readonly string[];
};

/**
 * The label a member sees for a phrase's reading, from its top candidate and
 * the runner-up: a label, never a percentage. Tune
 * the thresholds here, in one place.
 */
export function labelFor(top: Candidate | undefined, runnerUp?: Candidate): Label {
  if (!top) return "Assumed";
  if (top.glossary?.ambiguous) return "Two readings";
  if (runnerUp && top.score - runnerUp.score < CLOSE_RUNNER_UP && runnerUp.id !== top.id)
    return "Two readings";
  switch (top.matchedBy) {
    case "term":
    case "kpi":
      return "Glossary term";
    case "verified":
      return "Verified";
    case "synonym":
    case "label":
    case "name":
      return "Synonym";
    default:
      return "Close match";
  }
}

function scored(
  target: ResolverTarget,
  matchedBy: MatchedBy,
  matched: string,
  strength = STRENGTH[matchedBy],
  extra: Partial<Candidate> = {},
): Candidate {
  // A reading a person settled is theirs to vouch for, not the ledger's.
  const settled = matchedBy === "verified";
  const multiplier = target.confidence && !settled ? CONFIDENCE[target.confidence] : 1;
  return {
    id: target.id,
    kind: target.kind,
    ...(target.dataset ? { dataset: target.dataset } : {}),
    ...(target.field ? { field: target.field } : {}),
    ...(target.fieldKind ? { fieldKind: target.fieldKind } : {}),
    label: target.label,
    matchedBy,
    matched,
    score: Math.round(strength * multiplier),
    ...(target.confidence ? { measureConfidence: target.confidence } : {}),
    ...(target.joinedAs ? { joinedAs: target.joinedAs } : {}),
    ...extra,
  };
}

/** Best candidate per target, ranked; the top one loses points when the reading is in doubt. */
function ranked(all: readonly Candidate[]) {
  // A dataset is a reading only when no field or term is: "orders" counts orders.
  const fields = all.filter((candidate) => candidate.kind !== "dataset");
  const candidates = fields.length ? fields : all;
  const best = new Map<string, Candidate>();
  for (const candidate of candidates) {
    const seen = best.get(candidate.id);
    if (!seen || candidate.score > seen.score) best.set(candidate.id, candidate);
  }
  const list = [...best.values()].sort(
    (a, b) => b.score - a.score || a.label.localeCompare(b.label),
  );
  const [top, runnerUp] = list;
  if (
    top &&
    (top.glossary?.ambiguous || (runnerUp && top.score - runnerUp.score < CLOSE_RUNNER_UP))
  )
    list[0] = { ...top, score: Math.max(0, top.score - AMBIGUITY_PENALTY) };
  return list.slice(0, 3);
}

const TIME_RANGE =
  /\b(?:(?:last|this|next|past|previous|prior)\s+(?:\d+\s+)?(?:day|week|month|quarter|year|fiscal year)s?|(?:year|month|quarter|week)\s+to\s+date|ytd|mtd|qtd|today|yesterday|q[1-4](?:\s+\d{4})?|(?:in|since|during|for)\s+(?:19|20)\d{2}|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:\s+(?:19|20)\d{2})?)\b/gi;
const TIME_GRAIN =
  /\b(?:by|per|each|every)\s+(?:day|week|month|quarter|year)\b|\b(?:daily|weekly|monthly|quarterly|yearly|annually|over time|trend)\b/gi;

function timePhrases(question: string): TimePhrase[] {
  const found: TimePhrase[] = [];
  for (const [pattern, kind] of [
    [TIME_RANGE, "range"],
    [TIME_GRAIN, "grain"],
  ] as const)
    for (const match of question.matchAll(pattern)) {
      const start = match.index ?? 0;
      found.push({ text: match[0], span: [start, start + match[0].length], kind });
    }
  return found.sort((a, b) => a.span[0] - b.span[0]);
}

/**
 * Reads a question against a release's index: phrases of up to five
 * words, longest first, each matched in order of strength (a glossary term or
 * KPI; a field's synonym, label or name; the same stemmed; then word overlap
 * with descriptions and meanings), plus readings people settled for close
 * questions. Pure and deterministic, so a record's resolution is the same on
 * every reload. Time words are reported apart: they set a range or grain,
 * which the query states or assumes.
 */
export function resolveQuestion(index: ResolverIndex, question: string): Resolution {
  const text = question.slice(0, 2_000);
  const tokens = tokenize(text);
  const time = timePhrases(text);
  const inTime = (start: number, end: number) =>
    time.some((phrase) => start >= phrase.span[0] && end <= phrase.span[1]);
  const used = new Array<boolean>(tokens.length).fill(false);
  const questionWords = contentStems(text);
  const phrases: Phrase[] = [];
  const settledFor = index.settled.filter(
    (reading) => similarity(reading.words, questionWords) >= SETTLED_SIMILARITY,
  );

  const candidatesFor = (phrase: string): Candidate[] => {
    const key = normalName(phrase);
    const found: Candidate[] = [];
    const term = index.glossary.get(key);
    if (term)
      for (const id of term.fields) {
        const target = index.targets.get(id);
        if (target)
          found.push(
            scored(target, term.kpi ? "kpi" : "term", phrase, undefined, {
              glossary: {
                term: term.term,
                ...(term.meanings[0] ? { meaning: term.meanings[0] } : {}),
                ambiguous: term.ambiguous,
              },
            }),
          );
      }
    for (const entry of index.names.get(key) ?? []) {
      const target = index.targets.get(entry.target);
      if (target) found.push(scored(target, entry.matchedBy, phrase));
    }
    if (found.length === 0)
      for (const id of index.stems.get(key.split(" ").map(stem).join(" ")) ?? []) {
        const target = index.targets.get(id);
        if (target) found.push(scored(target, "normalised", phrase));
      }
    for (const reading of settledFor) {
      if (normalName(reading.phrase) !== key) continue;
      const target = index.targets.get(reading.target);
      if (target)
        found.push(
          scored(target, "verified", phrase, undefined, {
            settled: {
              id: reading.id,
              source: reading.source,
              ...(reading.number === undefined ? {} : { number: reading.number }),
            },
          }),
        );
    }
    return found;
  };

  const add = (from: number, to: number, candidates: Candidate[], inGlossary: boolean) => {
    const start = tokens[from]!.start;
    const end = tokens[to - 1]!.end;
    const list = ranked(candidates);
    for (let i = from; i < to; i++) used[i] = true;
    phrases.push({
      id: `p${phrases.length + 1}`,
      text: text.slice(start, end),
      span: [start, end],
      candidates: list,
      label: labelFor(list[0], list[1]),
      inGlossary,
      ambiguous:
        Boolean(list[0]?.glossary?.ambiguous) || labelFor(list[0], list[1]) === "Two readings",
    });
  };

  for (let width = Math.min(index.maxWords, 5); width >= 1; width--) {
    for (let from = 0; from + width <= tokens.length; from++) {
      const to = from + width;
      if (used.slice(from, to).some(Boolean)) continue;
      const words = tokens.slice(from, to).map((token) => token.word);
      if (words.every((word) => STOPWORDS.has(word))) continue;
      // A phrase never starts or ends on a stopword ("of revenue"), and time words are time's.
      if (STOPWORDS.has(words[0]!) || STOPWORDS.has(words.at(-1)!)) continue;
      if (inTime(tokens[from]!.start, tokens[to - 1]!.end)) continue;
      const phrase = text.slice(tokens[from]!.start, tokens[to - 1]!.end);
      const candidates = candidatesFor(phrase);
      if (candidates.length) add(from, to, candidates, index.glossary.has(normalName(phrase)));
    }
  }

  // Word overlap with descriptions and meanings, for single words nothing named.
  const unmatched: string[] = [];
  tokens.forEach((token, at) => {
    if (used[at] || STOPWORDS.has(token.word) || token.word.length < 3) return;
    if (inTime(token.start, token.end) || /^\d+$/.test(token.word)) return;
    const word = new Set([stem(token.word)]);
    const candidates: Candidate[] = [];
    for (const target of index.targets.values()) {
      if (overlap(word, target.words) === 0) continue;
      // Fewer words in the description: a sharper match.
      const sharpness = Math.min(1, 6 / Math.max(target.words.size, 1));
      candidates.push(
        scored(
          target,
          "description",
          token.word,
          Math.round(STRENGTH.description * (0.6 + 0.4 * sharpness)),
        ),
      );
    }
    if (candidates.length) add(at, at + 1, candidates, false);
    else unmatched.push(token.word);
  });

  phrases.sort((a, b) => a.span[0] - b.span[0]);
  return {
    version: RESOLVER_VERSION,
    question: text,
    phrases: phrases.map((phrase, order) => ({ ...phrase, id: `p${order + 1}` })),
    time,
    unmatched,
  };
}

/** Every candidate id a resolution offered, for checking `run_query`'s interpretation. */
export const candidateIds = (resolution: Resolution) =>
  new Set(
    resolution.phrases.flatMap((phrase) => phrase.candidates.map((candidate) => candidate.id)),
  );

/**
 * What the model reads back: phrases with their top candidates, labels and
 * scores. The question is the member's; the names come from the release.
 */
export function resolutionForModel(resolution: Resolution) {
  return {
    phrases: resolution.phrases.map((phrase) => ({
      id: phrase.id,
      phrase: phrase.text,
      label: phrase.label,
      inGlossary: phrase.inGlossary,
      candidates: phrase.candidates.map((candidate) => ({
        id: candidate.id,
        ...(candidate.dataset ? { dataset: candidate.dataset } : {}),
        ...(candidate.field ? { field: candidate.field, kind: candidate.fieldKind } : {}),
        label: candidate.label,
        matchedBy: candidate.matchedBy,
        score: candidate.score,
        ...(candidate.measureConfidence ? { confidence: candidate.measureConfidence } : {}),
        ...(candidate.glossary?.meaning ? { meaning: candidate.glossary.meaning } : {}),
      })),
    })),
    time: resolution.time.map((phrase) => ({ phrase: phrase.text, kind: phrase.kind })),
    ...(resolution.unmatched.length ? { unmatched: resolution.unmatched } : {}),
  };
}
