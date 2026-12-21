import type { DatasetQuery } from "../protocol";

/**
 * How an answer was read: its query in business words, one part per
 * measure, dimension, time and filter, each with where it came from. The app
 * builds it from the turn's record and shows it in the Explain panel; the
 * card itself only offers thumbs, Explain and Report a problem.
 */

/** Another reading of a part, with the query that uses it instead. */
export type ReadingAlternative = {
  readonly id: string;
  readonly label: string;
  readonly detail?: string;
  /** The match score, for Editors only: never shown as confidence. */
  readonly score?: number;
  /** The answer's query with this reading; absent when it can't be swapped in place. */
  readonly query?: DatasetQuery;
};

/** Where a part came from, as the Explain panel badges it. */
export type ReadingOrigin =
  /** Matched something a person wrote: a glossary term, a synonym or label, a convention, a verified answer. */
  | "defined"
  /** Read from the question's own words: a field name, a close match, a description. */
  | "inferred"
  /** Not in the question: the assistant's or the dataset's default (sorting, limits, time grain). */
  | "default"
  /** Carried over from an earlier question in the chat. */
  | "earlier";

/** One kind of context the assistant checked for a part, and whether it found anything. */
export type ReadingCheck = {
  readonly source: "glossary" | "field";
  readonly found: boolean;
  readonly detail?: string;
};

export type ReadingPart = {
  /** Stable within the answer, e.g. `measure:gross_revenue`; what a flag names. */
  readonly id: string;
  readonly kind: "measure" | "dimension" | "time" | "filter";
  readonly label: string;
  readonly state: "plain" | "two-readings" | "assumed" | "carried";
  /** The label the trace uses: Glossary term, Synonym, Close match, Two readings, Assumed. */
  readonly labelText?: string;
  /** The question's words this part came from. */
  readonly phrase?: string;
  /** What it matched, e.g. synonym “revenue” on orders.gross_revenue. */
  readonly matched?: string;
  readonly glossary?: { readonly term: string; readonly meaning?: string };
  readonly measureConfidence?: string;
  /** The model's reason, when it didn't take the top candidate. */
  readonly reason?: string;
  /** Where an assumed part came from, e.g. "dataset default". */
  readonly source?: string;
  /** The earlier turn (index) a carried part came from. */
  readonly carriedFrom?: number;
  readonly score?: number;
  /** The released correction behind the reading. */
  readonly correction?: number;
  /** The reading came from a verified answer, and where that came from. */
  readonly verified?: "correction" | "confirmation" | "manual";
  /** That verified answer, so an Editor can remove it from the Explain panel. */
  readonly verifiedId?: string;
  readonly alternatives?: readonly ReadingAlternative[];
  readonly origin?: ReadingOrigin;
  /** The match score as a badge, for everyone; the number itself stays Editor-only. */
  readonly confidence?: "high" | "medium" | "low";
  /** The field the part reads, `dataset.field`, when it is one. */
  readonly field?: string;
  /**
   * Where that field is defined, when the query reaches it through a
   * relationship: `accounts.plan` for `events.account.plan`.
   */
  readonly home?: string;
  /** What the assistant checked in your definitions for this part. */
  readonly checks?: readonly ReadingCheck[];
};

/** Where a correction to this answer stands. */
export type ReadingCorrection = {
  readonly number: number;
  readonly status: "open" | "previewed" | "inDraft" | "released" | "noChange" | "dismissed";
  readonly draftName?: string;
  readonly releasedIn?: number;
};

export type AnswerReading = {
  readonly parts: readonly ReadingPart[];
  readonly summary: string;
  /** Some part was in doubt: two readings, assumed or carried over. */
  readonly weak?: boolean;
  /** Whether the model said how it read the question: valid, invalid or absent. */
  readonly interpretation?: string;
  readonly correction?: ReadingCorrection;
  /** The question as the member typed it. */
  readonly question?: string;
  readonly dataset?: string;
  /** Context read as prompt text for every part, not matched to one. */
  readonly alsoRead?: {
    readonly businessContext: boolean;
    readonly earlierTurns: number;
  };
};

/**
 * A host's side of explaining answers: what the card does when a member rates
 * one, reports it or asks for its explanation. The embed has none.
 */
export type AnswerReadings = {
  /** ⋯ Report a problem (no part), or a part to correct. */
  readonly report?: (answerId: string, part?: ReadingPart) => void;
  /** Thumbs on the card's header. */
  readonly rate?: (answerId: string, rating: "up" | "down") => Promise<string | void>;
  /** Opens the answer's explanation (Explain). */
  readonly openTrace?: (answerId: string) => void;
  /** Closes it: Explain again on the answer whose explanation is showing. */
  readonly closeTrace?: () => void;
  /** The answer whose trace is currently visible, so its launcher stays active. */
  readonly activeTrace?: string | null;
  /**
   * Where an answer the member sent to their team stands, as one line for its
   * card ("Reviewed by your team: the answer is right"); none for the rest.
   */
  readonly replyOf?: (answerId: string) => string | undefined;
};

/** Where a correction stands, in a line: "Correction #12 · in draft fix-revenue". */
export function correctionLine(correction: ReadingCorrection): string {
  const head = `Correction #${correction.number}`;
  switch (correction.status) {
    case "released":
      // No numbered versions: what's published is Production.
      return "Fixed and published";
    case "inDraft":
      return `${head} · in draft${correction.draftName ? ` ${correction.draftName}` : ""}`;
    case "previewed":
      return `${head} · fix previewed`;
    // The team's reply from its Inbox, told to whoever sent it.
    case "noChange":
      return "Reviewed by your team: the answer is right";
    case "dismissed":
      return "Reviewed by your team: won't change";
    default:
      return `${head} · open`;
  }
}
