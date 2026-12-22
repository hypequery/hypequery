// Shared by the server checks and browser components: no server imports.
import type { FirstPassFinding } from "./first-pass";

/** A child table's key into a parent table (a drafted belongsTo, or matching key names). */
export type ParentLink = {
  readonly table: string;
  readonly from: string;
  readonly to: string;
  /** The drafted relationship's name, when the draft has one. */
  readonly relationship?: string;
};

/** Where the column that decides a scale lives: the table itself or a parent through a link. */
export type ScaleSplit = {
  readonly table: string;
  readonly column: string;
  readonly via?: ParentLink;
  /** Enum values only (they are in the column type, not sampled data). */
  readonly values?: readonly string[];
};

/** What the measure checks measured; names and counts only, safe for provider context. */
export type MeasureFindingDetail =
  | {
      readonly kind: "mixed-scale";
      readonly column: string;
      readonly split: ScaleSplit;
      /** Distinct sampled ranges, e.g. [[0, 10], [1, 5]]; empty for a column named after a kind. */
      readonly ranges: readonly (readonly [number, number])[];
      /** How many split values the column is set for, when it is named after one of them (nps_group). */
      readonly kinds?: number;
    }
  | {
      readonly kind: "snapshot";
      readonly column: string;
      readonly entity: string;
      readonly date: string;
    }
  | {
      readonly kind: "flag-rows";
      readonly column: string;
      readonly rows: number;
      readonly flagged: number;
      /** Set on a child table whose rows point at flagged parent rows (comments → responses.is_test). */
      readonly parent?: {
        readonly table: string;
        readonly column: string;
        readonly link: ParentLink;
      };
    }
  | {
      readonly kind: "rollup";
      /** The chosen table this one is filled from. */
      readonly source: string;
      /** The materialized view that fills it (the table itself when it holds its own rows). */
      readonly view: string;
      /** The source keeps versions of its rows (ReplacingMergeTree, collapsing). */
      readonly versioned: boolean;
    };

export type MeasureFinding = FirstPassFinding & { readonly detail: MeasureFindingDetail };

export const MEASURE_FINDING_KINDS: ReadonlySet<string> = new Set([
  "mixed-scale",
  "snapshot",
  "flag-rows",
  "rollup",
]);

/** The measured detail of a measure finding, or undefined for any other finding. */
export function measureFindingDetail(finding: FirstPassFinding): MeasureFindingDetail | undefined {
  const detail = (finding as Partial<MeasureFinding>).detail;
  return MEASURE_FINDING_KINDS.has(finding.kind) && detail?.kind === finding.kind
    ? detail
    : undefined;
}

/** `score_type` → "score type": a column name in the member's words. */
export const spoken = (column: string) => column.replace(/_/g, " ");
