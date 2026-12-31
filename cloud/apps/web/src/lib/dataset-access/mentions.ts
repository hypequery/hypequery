/**
 * Whether stored chat content (a transcript, a turn, a trace) came from data a
 * member can't see now. It reads what tools were asked and answered, never the
 * member's own words.
 *
 * A dataset the release doesn't have counts as closed too: it may be a limited
 * one under an older name, and a name someone made up must not read differently
 * from a real one.
 */
export type OpenData = {
  readonly open: ReadonlySet<string>;
  readonly closed: ReadonlySet<string>;
  /** Names of joins into closed datasets, whose fields read `join.field`. */
  readonly closedJoins: ReadonlySet<string>;
};

/** What a tool answers for a dataset that isn't there: nothing was read. */
const UNKNOWN_DATASET = "There is no dataset named";
/** Keys that name the dataset beside them. */
const DATASET_KEYS = new Set(["dataset", "datasetName"]);
/** The person's own text, which says nothing about what they were shown. */
const OWN_WORDS = new Set(["user", "mentions", "question", "displayText"]);

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const says = (value: unknown, text: string) => JSON.stringify(value ?? "").includes(text);

/** Tool calls that named no dataset there is: their ids, in a model transcript. */
function unansweredCalls(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const item of value) unansweredCalls(item, found);
  else if (isObject(value)) {
    if (value.type === "tool_result" && says(value.content, UNKNOWN_DATASET))
      found.add(String(value.tool_use_id));
    else for (const item of Object.values(value)) unansweredCalls(item, found);
  }
  return found;
}

export function mentionsClosedData(content: unknown, known: OpenData): boolean {
  const unanswered = unansweredCalls(content);
  const fieldOfClosed = (text: string) => {
    const [, name] = /^(?:[a-z]+:)?([A-Za-z_][A-Za-z0-9_]*)\.[A-Za-z_]/.exec(text) ?? [];
    return name !== undefined && (known.closedJoins.has(name) || known.closed.has(name));
  };
  const walk = (value: unknown): boolean => {
    if (typeof value === "string") {
      if (fieldOfClosed(value)) return true;
      // Tool results are JSON in a string.
      if (!/^\s*[[{]/.test(value)) return false;
      try {
        return walk(JSON.parse(value));
      } catch {
        return [...known.closed].some((name) => says(value, name));
      }
    }
    if (Array.isArray(value)) return value.some(walk);
    if (!isObject(value)) return false;
    // A person's message in the model's transcript; tool results come under the same role.
    if (value.role === "user" && typeof value.content === "string") return false;
    if (value.type === "text") return false;
    if (value.type === "tool_use" && unanswered.has(String(value.id))) return false;
    if (value.type === "tool_result" && unanswered.has(String(value.tool_use_id))) return false;
    // A trace's event for a query on a dataset that isn't there.
    if (
      Object.values(value).some(
        (item) => typeof item === "string" && item.startsWith(UNKNOWN_DATASET),
      )
    )
      return false;
    return Object.entries(value).some(([key, item]) => {
      if (OWN_WORDS.has(key)) return false;
      if (DATASET_KEYS.has(key) && typeof item === "string" && item) return !known.open.has(item);
      // A model as `get_model` returned it.
      if (key === "datasets" && Array.isArray(item))
        return item.some(
          (entry) =>
            (isObject(entry) && typeof entry.name === "string" && !known.open.has(entry.name)) ||
            (typeof entry === "string" ? !known.open.has(entry) : walk(entry)),
        );
      return known.closed.has(key) || walk(item);
    });
  };
  return walk(content);
}

/** Whether a summary of earlier messages names a closed dataset. */
export const summaryMentions = (text: string, closed: ReadonlySet<string>) =>
  [...closed].some((name) =>
    new RegExp(`(?<![A-Za-z0-9_])${name}(?![A-Za-z0-9_])`, "i").test(text),
  );
