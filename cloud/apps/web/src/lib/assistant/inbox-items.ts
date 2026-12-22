import {
  CAUSE_LABELS,
  DRAFT_CAUSES,
  diagnosisSchema,
  fixSchema,
  type Fix,
} from "@/lib/chat-record/fix";

/**
 * What the Inbox shows of each item (Developers and Admins). Answer feedback
 * carries its summary (question and answer title), the member's words, the
 * diagnosis and, for a correction an Analyst sent to the team, a projected
 * copy of its trace with the change they propose. A request carries what the
 * Analyst sent (closed corrections from before 0103 are requests with a
 * trace). Nothing else of a member's private chat reaches the page.
 */

export type InboxKind = "flag" | "correction" | "request";
export type InboxSource = "feedback" | "request";
/**
 * `open` and `inDraft` are open; the rest are closed: `released` with its
 * draft, `noChange` or `dismissed` by hand, `drafted` when a draft was started.
 */
export type InboxStatus = "open" | "inDraft" | "released" | "noChange" | "dismissed" | "drafted";

/** The projected trace a correction sent to the team carries: the question and how it was read. */
export interface InboxTrace {
  readonly question: string | null;
  readonly parts: readonly {
    readonly id: string;
    readonly label: string;
    readonly state: string;
  }[];
  readonly summary: string | null;
  /** The part the Analyst said was wrong. */
  readonly partId: string | null;
}

export interface InboxItem {
  readonly source: InboxSource;
  readonly id: string;
  readonly kind: InboxKind;
  /** Feedback's project-wide number ("Flag #12"); requests have none. */
  readonly number: number | null;
  /** A thumbs-down rather than a written flag. */
  readonly thumbsDown: boolean;
  /** Who sent it: a name or email, "A customer" or "A teammate". */
  readonly from: string;
  /** ISO 8601. */
  readonly createdAt: string;
  /** The answer's title, or its question. */
  readonly title: string | null;
  /** The question the member asked, in their words. */
  readonly question: string | null;
  /** The step the item is about, as the data model labels it, e.g. "Gross revenue". */
  readonly step: string | null;
  /** The member's words, or the request as sent. */
  readonly words: string | null;
  /** Why the answer was wrong, from the diagnosis ("Glossary missing: …"). */
  readonly cause: string | null;
  /** The change it proposes, as a sentence ("Add “GBP” as a synonym of Fare revenue"). */
  readonly fix: string | null;
  /** What "Start a draft" sends the draft's chat; null when there is nothing to change. */
  readonly draftSeed: string | null;
  readonly status: InboxStatus;
  /** The draft it waits in, or was released from. */
  readonly draft: { readonly id: string | null; readonly name: string | null } | null;
  readonly releasedIn: number | null;
  /** ISO 8601; null while open. */
  readonly closedAt: string | null;
  readonly closedBy: string | null;
  readonly trace: InboxTrace | null;
  /** The change made in its draft, in one line ("Added “GBP” as a synonym of Fare revenue"). */
  readonly change: string | null;
  /** The answer it is about can be opened (its chat still exists, and it isn't a customer's). */
  readonly answer: boolean;
}

const OPEN: ReadonlySet<InboxStatus> = new Set(["open", "inDraft"]);
export const isOpen = (item: Pick<InboxItem, "status">) => OPEN.has(item.status);

const who = (name: string | null | undefined, email: string | null | undefined) =>
  name?.trim() || email?.trim() || null;

/** A field's label in the live data model, by dataset and field name; undefined when unknown. */
export type FieldLabel = (dataset: string, field: string) => string | undefined;

/** "unit_id" → "Unit id": a field the model gives no label. */
const humanize = (name: string) => {
  const words = name.replace(/[_.]+/g, " ").trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : name;
};

/**
 * The step an item is about, as the data model labels it: "measure:bookings"
 * → "Bookings". Only a measure or a dimension names one; a dataset or
 * anything else is no step.
 */
function stepOf(nodeId: string | null, dataset: string | null, labelOf?: FieldLabel) {
  const match = nodeId?.match(/^(?:measure|dimension):(.+)$/);
  if (!match) return null;
  // A qualified id ("orders.bookings") names its dataset itself.
  const qualified = match[1]!.lastIndexOf(".");
  const field = qualified >= 0 ? match[1]!.slice(qualified + 1) : match[1]!;
  const from = qualified >= 0 ? match[1]!.slice(0, qualified) : dataset;
  return (from ? labelOf?.(from, field) : undefined) ?? humanize(field);
}

const str = (value: unknown) => (typeof value === "string" && value.trim() ? value : null);

const quote = (values: readonly string[]) => values.map((value) => `“${value}”`).join(", ");

/**
 * A change as a sentence, with fields as the data model labels them: what
 * an item proposes ("Add …"), or what its draft did (`done`: "Added …").
 */
export function changeSentence(fix: Fix, labelOf?: FieldLabel, done = false): string {
  const verb = (now: string, then: string) => (done ? then : now);
  const fieldName = (qualified: string) => {
    const at = qualified.lastIndexOf(".");
    const dataset = at >= 0 ? qualified.slice(0, at) : "";
    const field = at >= 0 ? qualified.slice(at + 1) : qualified;
    return (dataset ? labelOf?.(dataset, field) : undefined) ?? humanize(field);
  };
  switch (fix.target) {
    case "glossary":
      return `${verb("Add", "Added")} “${fix.term}” to the glossary: ${fix.meaning}`;
    case "field-metadata": {
      const field = fieldName(`${fix.dataset}.${fix.field}`);
      const parts = [
        fix.synonyms?.length
          ? `${verb("add", "added")} ${quote(fix.synonyms)} as ${fix.synonyms.length === 1 ? "a synonym" : "synonyms"} of ${field}`
          : null,
        fix.label ? `${verb("rename", "renamed")} ${field} to “${fix.label}”` : null,
        fix.description ? `${verb("describe", "described")} ${field}: ${fix.description}` : null,
      ].filter((part): part is string => Boolean(part));
      const line = parts.join("; ") || `${verb("change", "changed")} ${field}`;
      return line[0]!.toUpperCase() + line.slice(1);
    }
    case "model":
      return `${verb("Change", "Asked to change")} the data model: ${fix.request}`;
    case "convention":
      return `${verb("Add", "Added")} a convention: ${fix.text}`;
    default:
      return fix.guidance ? `Ask again: ${fix.guidance}` : "No change to the model";
  }
}

export type FeedbackRow = {
  readonly id: string;
  readonly number: number;
  readonly kind: "thumbs-up" | "thumbs-down" | "flag" | "correction";
  readonly status: "open" | "previewed" | "inDraft" | "released" | "noChange" | "dismissed";
  readonly nodeId: string | null;
  readonly text: string | null;
  readonly summary: Record<string, unknown> | null;
  readonly diagnosis: Record<string, unknown> | null;
  /** A correction sent to the team: its projected trace, part and proposed change. */
  readonly trace: Record<string, unknown> | null;
  /** The change staged in its draft. */
  readonly fix: Record<string, unknown> | null;
  readonly origin: "feedback" | "diagnosis" | "team" | "staged";
  readonly recordId: string | null;
  readonly draftId: string | null;
  readonly draftName: string | null;
  readonly releasedIn: number | null;
  readonly tenantId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly closedAt: string | null;
  readonly authorName: string | null;
  readonly authorEmail: string | null;
  readonly closedByName: string | null;
  readonly closedByEmail: string | null;
};

/** One answer feedback row as the Inbox shows it. */
export function feedbackItem(row: FeedbackRow, labelOf?: FieldLabel): InboxItem {
  const kind: InboxKind = row.kind === "correction" ? "correction" : "flag";
  const title = str(row.summary?.title) ?? str(row.summary?.question);
  const trace = row.trace ? traceOf(row.trace) : null;
  const step =
    trace?.parts.find((part) => part.id === (trace.partId ?? row.nodeId))?.label ??
    stepOf(row.nodeId, str(row.summary?.dataset), labelOf);
  const words = str(row.text);
  const diagnosis = diagnosisSchema.safeParse(row.diagnosis);
  const first = diagnosis.success ? diagnosis.data.causes[0] : undefined;
  // The change the Analyst sent leads; otherwise the diagnosis's.
  const sent = row.trace ? fixSchema.safeParse(row.trace.fix) : null;
  const fix = sent?.success
    ? changeSentence(sent.data, labelOf)
    : first?.fix
      ? changeSentence(first.fix, labelOf)
      : null;
  const staged = row.fix ? fixSchema.safeParse(row.fix) : null;
  const question = str(row.summary?.question) ?? trace?.question ?? null;
  const cause = first ? `${CAUSE_LABELS[first.cause] ?? first.cause}: ${first.evidence}` : null;
  const changes = Boolean(words || fix || (first && DRAFT_CAUSES.has(first.cause)));
  const label = kind === "correction" ? "Correction" : "Flag";
  const draftSeed = changes
    ? [
        `${label} #${row.number} on “${title ?? "an answer"}”${step ? ` (${step})` : ""}`,
        question && question !== title ? `They asked “${question}”` : null,
        words ? `They said “${words}”` : null,
        fix ? `Proposed fix: ${fix}` : cause,
      ]
        .filter(Boolean)
        .join(". ")
    : null;
  // Previewed is still waiting for someone; the Inbox doesn't tell them apart.
  const status: InboxStatus = row.status === "previewed" ? "open" : row.status;
  const closed = status === "released" || status === "noChange" || status === "dismissed";
  return {
    source: "feedback",
    id: row.id,
    kind,
    number: row.number,
    thumbsDown: row.kind === "thumbs-down",
    from: who(row.authorName, row.authorEmail) ?? (row.tenantId ? "A customer" : "A teammate"),
    createdAt: row.createdAt,
    title,
    question,
    step,
    words,
    cause,
    fix,
    draftSeed,
    status,
    draft: row.draftId || row.draftName ? { id: row.draftId, name: row.draftName } : null,
    releasedIn: row.releasedIn,
    closedAt: closed ? (row.closedAt ?? row.updatedAt) : null,
    closedBy: closed ? who(row.closedByName, row.closedByEmail) : null,
    trace,
    change: staged?.success ? changeSentence(staged.data, labelOf, true) : null,
    // A customer's answer is scoped to them: the Inbox doesn't run it as an Editor.
    answer: Boolean(row.recordId) && !row.tenantId,
  };
}

export type RequestRow = {
  readonly id: string;
  readonly request: string;
  readonly trace: Record<string, unknown> | null;
  readonly createdAt: string;
  readonly resolvedAt: string | null;
  readonly resolution: "drafted" | "dismissed" | null;
  readonly authorName: string | null;
  readonly authorEmail: string | null;
  readonly resolverName: string | null;
  readonly resolverEmail: string | null;
};

/** The question and reading parts of a correction's projected trace; nothing else of it. */
function traceOf(trace: Record<string, unknown>): InboxTrace {
  const reading = (trace.reading ?? null) as { parts?: unknown; summary?: unknown } | null;
  const parts = Array.isArray(reading?.parts)
    ? reading.parts.flatMap((part: unknown) => {
        const { id, label, state } = (part ?? {}) as Record<string, unknown>;
        return typeof id === "string" && typeof label === "string"
          ? [{ id, label, state: typeof state === "string" ? state : "plain" }]
          : [];
      })
    : [];
  return {
    question: str(trace.question),
    parts,
    summary: str(reading?.summary),
    partId: str(trace.partId),
  };
}

/** One request, or correction sent to the team, as the Inbox shows it. */
export function requestItem(row: RequestRow): InboxItem {
  const trace = row.trace ? traceOf(row.trace) : null;
  const status: InboxStatus = row.resolvedAt ? (row.resolution ?? "dismissed") : "open";
  return {
    source: "request",
    id: row.id,
    kind: row.trace ? "correction" : "request",
    number: null,
    thumbsDown: false,
    from: who(row.authorName, row.authorEmail) ?? "A teammate",
    createdAt: row.createdAt,
    title: row.trace ? str(row.trace.title) : null,
    question: trace?.question ?? null,
    step: trace?.parts.find((part) => part.id === trace.partId)?.label ?? null,
    // As sent: a correction's request already names its step, note and fix.
    words: row.request,
    cause: null,
    fix: null,
    // The request names what to change, as the Analyst sent it.
    draftSeed: row.request,
    status,
    draft: null,
    releasedIn: null,
    closedAt: row.resolvedAt,
    closedBy: row.resolvedAt ? who(row.resolverName, row.resolverEmail) : null,
    trace,
    change: null,
    // A request names a metric, not an answer; an older correction's answer is its trace.
    answer: false,
  };
}

/** Open items newest first; closed ones most recently closed first. */
export function sortInbox(items: readonly InboxItem[], state: "open" | "closed") {
  const at = (item: InboxItem) =>
    Date.parse((state === "closed" ? item.closedAt : null) ?? item.createdAt) || 0;
  return [...items].sort((a, b) => at(b) - at(a));
}

/** Field labels from a deployment contract: `datasets[].measures|dimensions[].label`. */
export function contractLabels(contract: unknown): FieldLabel {
  const labels = new Map<string, string>();
  const datasets = (contract as { datasets?: unknown } | null)?.datasets;
  for (const dataset of Array.isArray(datasets) ? datasets : []) {
    const { name, measures, dimensions } = (dataset ?? {}) as Record<string, unknown>;
    if (typeof name !== "string") continue;
    for (const field of [
      ...(Array.isArray(measures) ? measures : []),
      ...(Array.isArray(dimensions) ? dimensions : []),
    ]) {
      const { name: fieldName, label } = (field ?? {}) as Record<string, unknown>;
      if (typeof fieldName === "string" && typeof label === "string" && label.trim())
        labels.set(`${name}.${fieldName}`, label);
    }
  }
  return (dataset, field) => labels.get(`${dataset}.${field}`);
}
