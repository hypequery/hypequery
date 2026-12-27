import type { ReadingOrigin, ReadingPart } from "@hypequery/embed/internal/ui";
import { cn } from "@/lib/utils";

/** What each origin badge says, and what it means on hover. */
export const ORIGIN: Record<ReadingOrigin, { label: string; hint: string; className: string }> = {
  defined: {
    label: "Defined",
    hint: "Matched something your team wrote: a glossary term, a synonym, a convention or a verified answer.",
    className: "bg-success/10 text-success",
  },
  inferred: {
    label: "Inferred",
    hint: "Read from the words of your question: a field name or a close match.",
    className: "bg-accent-soft text-accent",
  },
  default: {
    label: "Default",
    hint: "Not in your question: the assistant's or the dataset's default, e.g. sorting or a limit.",
    className: "bg-draft-soft text-draft",
  },
  earlier: {
    label: "From earlier",
    hint: "Carried over from an earlier question in this chat.",
    className: "bg-muted text-muted-foreground",
  },
};

const CONFIDENCE: Record<
  NonNullable<ReadingPart["confidence"]>,
  { label: string; className: string }
> = {
  high: { label: "High confidence", className: "bg-success/10 text-success" },
  medium: { label: "Medium confidence", className: "bg-draft-soft text-draft" },
  low: { label: "Low confidence", className: "bg-destructive/10 text-destructive" },
};

const BADGE = "inline-flex shrink-0 items-center rounded px-1.5 py-0.5 text-xs font-medium";

export const originOf = (part: ReadingPart): ReadingOrigin =>
  part.origin ??
  (part.state === "carried" ? "earlier" : part.state === "assumed" ? "default" : "inferred");

/** Who settled a verified reading, as the badge says it on hover. */
export function verifiedBy(part: ReadingPart): string | undefined {
  if (!part.verified) return undefined;
  if (part.verified === "correction")
    return `From correction${part.correction !== undefined ? ` #${part.correction}` : ""}`;
  return part.verified === "confirmation" ? "Confirmed by an Editor" : "Added by an Editor";
}

/** Where the part came from; a reading people settled says so: "Defined · Verified". */
export function OriginBadge({ part, className }: { part: ReadingPart; className?: string }) {
  const origin = ORIGIN[originOf(part)];
  const verified = verifiedBy(part);
  return (
    <span
      data-slot="origin-badge"
      title={verified ? `${verified}. ${origin.hint}` : origin.hint}
      className={cn(BADGE, origin.className, className)}
    >
      {origin.label}
      {verified ? " · Verified" : null}
    </span>
  );
}

/** The match as a badge; Editors also see the score on hover. */
export function ConfidenceBadge({ part }: { part: ReadingPart }) {
  if (!part.confidence) return null;
  const confidence = CONFIDENCE[part.confidence];
  return (
    <span
      data-slot="confidence-badge"
      title={part.score !== undefined ? `Match score ${part.score}` : undefined}
      className={cn(BADGE, confidence.className)}
    >
      {part.state === "two-readings" ? "Two readings" : confidence.label}
    </span>
  );
}

/** The highlight a phrase gets in the question, by where its part came from. */
export const PHRASE_HIGHLIGHT: Record<ReadingOrigin, string> = {
  defined: "bg-success/15",
  inferred: "bg-accent-soft",
  default: "bg-draft-soft",
  earlier: "bg-muted",
};
