import type { StoredTurnRecord } from "./model";

/** A value without any `score` in it, however deep. */
function unscored(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(unscored);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== "score")
      .map(([key, entry]) => [key, unscored(entry)]),
  );
}

/** A record as a member who isn't an Editor sees it: the resolver's candidates without match scores. */
export function withoutScores(record: StoredTurnRecord): StoredTurnRecord {
  return {
    ...record,
    events: record.events.map((event) =>
      event.kind === "resolver"
        ? { ...event, body: unscored(event.body) as StoredTurnRecord["events"][number]["body"] }
        : event,
    ),
  };
}
