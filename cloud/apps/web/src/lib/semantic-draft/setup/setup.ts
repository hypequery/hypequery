// Type-only: the setup chat runs in the browser, away from ClickHouse code.
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { idLike } from "@hypequery/onboard-engine/name-parts";
import { schemaDatabases, tableDatabase, tableNameOf } from "@hypequery/onboard-engine/table-ref";
import { feedsDiscoveredTable, tableBlocker } from "@/lib/semantic-draft/issues/table-blockers";

const NUMBER = /^(?:Nullable\()?(?:U?Int\d+|Float\d+|Decimal)/;
const TIME = /^(?:Nullable\()?(?:Date|DateTime)/;

/** Who will query the API: the setup chat's first question, as chips. */
export const AUDIENCES = [
  ["dashboards", "Product dashboards"],
  ["agents", "AI agents"],
  ["internal", "Internal BI"],
  ["customers", "Customer-facing API"],
] as const;
export type Audience = (typeof AUDIENCES)[number][0];

export type SetupTable = {
  /** The table's key: bare in the default database, `database.table` otherwise. */
  readonly name: string;
  /** The database it is in; the picker groups by it when there are several. */
  readonly database: string;
  readonly note: string;
  readonly columns: number;
  readonly engine?: string;
  readonly rows?: number;
  readonly bytes?: number;
  readonly lastPartModifiedAt?: string;
  /** Why the app can't model it yet; such a table can't be picked. */
  readonly blocked?: string;
  /** Has both a number to aggregate and a time to group by. */
  readonly central: boolean;
};

const MAX_PRESELECTED = 5;

/**
 * Tables the setup chat offers, the ones that look central first: they have
 * something to measure and a time to slice it by. Only supported tables are
 * offered; engine and stored row counts are shown when available.
 */
export function setupTables(schema: DiscoveredSchema): SetupTable[] {
  const databases = schemaDatabases(schema);
  return schema.tables
    .filter((table) => table.supported && !feedsDiscoveredTable(schema, table))
    .map((table) => {
      const supported = table.columns.filter((column) => column.supported);
      const types = supported.map((column) => column.type);
      // Something to measure: a number that isn't an id or key.
      const measurable = supported.some(
        (column) => NUMBER.test(column.type) && !idLike(column.name),
      );
      return {
        name: table.name,
        database: tableDatabase(schema, table),
        bytes: table.bytes,
        lastPartModifiedAt: table.lastPartModifiedAt,
        blocked: tableBlocker(table),
        note: table.comment,
        columns: types.length,
        ...(table.engine ? { engine: table.engine } : {}),
        ...(table.rows === undefined ? {} : { rows: table.rows }),
        central: measurable && types.some((type) => TIME.test(type)),
      };
    })
    .sort(
      (a, b) =>
        // Several databases: grouped, the default first, in the connection's order.
        databases.indexOf(a.database) - databases.indexOf(b.database) ||
        Number(b.central) - Number(a.central) ||
        b.columns - a.columns ||
        a.name.localeCompare(b.name),
    );
}

const SIZE_UNITS = ["B", "KB", "MB", "GB", "TB", "PB"];

/** Stored size in binary units, e.g. "1.5 GB". */
export function storedSize(bytes: number): string {
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < SIZE_UNITS.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${unit ? value.toFixed(1) : value} ${SIZE_UNITS[unit]}`;
}

/** Discovery stores part times as ISO UTC ("2026-10-23T10:00:00Z"); shown to the minute. */
export function partModifiedTime(iso: string): string {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(iso);
  return match ? `${match[1]} ${match[2]} UTC` : iso;
}

export function preselectedTables(tables: readonly SetupTable[]): string[] {
  const eligible = tables.filter((table) => !table.blocked);
  const central = eligible.filter((table) => table.central);
  return (central.length ? central : eligible).slice(0, MAX_PRESELECTED).map((table) => table.name);
}

const stem = (word: string) => word.replace(/ies$/, "y").replace(/s$/, "");

/** Words of a description, stemmed, for the naive name match below. */
const descriptionWords = (description: string) =>
  new Set((description.toLowerCase().match(/[a-z][a-z0-9]{2,}/g) ?? []).map(stem));
/** A table or column name one of whose parts (`booking_ref` → booking) the words name. */
const named = (words: ReadonlySet<string>, name: string) =>
  name
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .some((part) => part.length >= 3 && words.has(stem(part)));

/**
 * Which of these table or column names the person's own description names
 * ("MRR from subscriptions" names `subscriptions`). A naive word match; tables
 * are matched without their database.
 */
export function namesInDescription(description: string, names: readonly string[]): string[] {
  const words = descriptionWords(description);
  return names.filter((name) => named(words, tableNameOf(name)));
}

/**
 * Tables named in the person's own description ("MRR from subscriptions"),
 * then the central ones. A naive word match, only used to pre-tick the picker.
 */
export function tablesForDescription(tables: readonly SetupTable[], description: string): string[] {
  const mentioned = namesInDescription(
    description,
    tables.filter((table) => !table.blocked).map((table) => table.name),
  );
  return [...new Set([...mentioned, ...preselectedTables(tables)])].slice(
    0,
    Math.max(MAX_PRESELECTED, mentioned.length),
  );
}

/** The first message the assistant gets: the person's own words, then their picks. */
export function setupRequest(input: {
  readonly description: string;
  readonly audiences: readonly Audience[];
  readonly tables: readonly string[];
  readonly priorityMetrics?: string;
  readonly anchor?: { metric: string; value: string; period: string; source: string };
}): string {
  const audiences = AUDIENCES.filter(([id]) => input.audiences.includes(id)).map(
    ([, label]) => label,
  );
  return [
    input.description,
    audiences.length ? `Who will query this API: ${audiences.join(", ")}.` : null,
    input.priorityMetrics?.trim()
      ? `User-stated priority metrics (unverified): ${input.priorityMetrics.trim()}`
      : null,
    input.anchor && Object.values(input.anchor).some((value) => value.trim())
      ? `User-stated anchor (unverified business context, not measured truth): ${input.anchor.metric || "Metric unspecified"}; value: ${input.anchor.value || "unspecified"}; period: ${input.anchor.period || "unspecified"}; source: ${input.anchor.source || "unspecified"}. Verify independently before drawing conclusions.`
      : null,
    `Draft a data model from these tables: ${input.tables.join(", ")}.`,
  ]
    .filter(Boolean)
    .join("\n\n");
}
