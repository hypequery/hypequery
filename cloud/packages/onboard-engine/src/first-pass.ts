import type { GrainCheckResult, GrainExamples } from "./grain-checks";
import type { DiscoveredSchema, DiscoveredTable } from "./introspection";

export type FirstPassFinding = {
  readonly id: string;
  readonly table: string;
  readonly column?: string;
  readonly samples?: readonly string[];
  readonly kind:
    | "versioned"
    | "grain"
    | "statuses"
    | "aggregate-state"
    | "mixed-scale"
    | "snapshot"
    | "flag-rows"
    | "rollup";
  readonly finding: string;
  readonly evidence: "metadata" | "sample";
  readonly proposedDefault: string;
  readonly effect: string;
  readonly question?: string;
  /**
   * Ask before the first draft: the evidence can't settle it and the
   * answer changes a number. Setup asks every unresolved issue with this set,
   * whatever its kind, in one batch before drafting; the rest come after.
   */
  readonly askBeforeDraft?: boolean;
  /** Customer-only query evidence, always removed before provider use. */
  readonly proof?: GrainCheckResult["proof"];
  readonly examples?: GrainExamples;
};
export type FirstPassAnalysis = {
  readonly findings: readonly FirstPassFinding[];
  readonly queries: number;
  readonly elapsedMs: number;
  readonly checkedTables: readonly string[];
  readonly skippedTables: readonly string[];
};
/**
 * Engines whose sorting key is the record key, so repeated keys mean unmerged
 * versions. A plain MergeTree sorting key orders rows and is rarely unique.
 */
const VERSIONED_FAMILIES = new Set([
  "ReplacingMergeTree",
  "CollapsingMergeTree",
  "VersionedCollapsingMergeTree",
]);
const familyOf = (table: DiscoveredTable) => table.engine?.replace(/^(?:Shared|Replicated)/, "");

function metadataFindings(schema: DiscoveredSchema): FirstPassFinding[] {
  return schema.tables
    .flatMap((table): FirstPassFinding[] => {
      const findings: FirstPassFinding[] = [];
      const family = familyOf(table);
      if (family && VERSIONED_FAMILIES.has(family)) {
        findings.push({
          id: `versioned:${table.name}`,
          table: table.name,
          kind: "versioned",
          evidence: "metadata",
          finding:
            family === "ReplacingMergeTree"
              ? `${table.name} keeps every version of a record; I'll read only the latest one.`
              : `${table.name} keeps rows that cancel earlier records; I'll read only the records that remain.`,
          proposedDefault: "Hold raw totals until the source can be resolved before aggregation.",
          effect: "Counting or summing raw rows can count earlier or cancelled records too.",
        });
      }
      if (
        family === "AggregatingMergeTree" ||
        // SimpleAggregateFunction columns hold plain values and read like their type.
        table.columns.some((column) => /^AggregateFunction\(/.test(column.type))
      )
        findings.push({
          id: `aggregate-state:${table.name}`,
          table: table.name,
          kind: "aggregate-state",
          evidence: "metadata",
          finding: `${table.name} contains stored aggregate results rather than ordinary event rows.`,
          proposedDefault:
            "Build its measures from its source table when that is selected; otherwise read its state columns with merge measures. Don't count or sum its rows.",
          effect: "Counting its rows does not count the original events.",
        });
      // Status columns are dimensions: totals count every status, and money measures
      // get their definition asked once, after drafting (decision 0014).
      return findings;
    })
    .slice(0, 50);
}

/**
 * Metadata only: engines, aggregate states and sampled status values. Duplicate
 * and deleted-row checks run later, on the tables the user picks.
 */
export function analyseFirstPass(schema: DiscoveredSchema): FirstPassAnalysis {
  return {
    findings: metadataFindings(schema),
    queries: 0,
    elapsedMs: 0,
    checkedTables: [],
    skippedTables: [],
  };
}
