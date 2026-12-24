"use client";
import { StepsDisclosure } from "@/components/assistant/steps-disclosure";
import type { DraftState } from "@/lib/semantic-draft/draft-state";
import { mergeableStateOf } from "@hypequery/onboard-engine/field-type";
import { tupleElementsOf } from "@hypequery/onboard-engine/tuple-elements";
import { rowResolutionFor } from "@hypequery/onboard-engine/row-resolution";
import { needsCore, notIncludedReason } from "@/lib/semantic-draft/issues/not-included-reasons";
import { feedsDiscoveredTable, tableBlocker } from "@/lib/semantic-draft/issues/table-blockers";
import { datasetTables } from "@/lib/datasets/dataset-source";

/**
 * What the model leaves out for now and why, one line per chosen table: the app
 * limitations, or a table the assistant didn't use. Tables left out come first;
 * a table in the model that is missing only some columns says it's in. Nothing
 * here waits on the member, so it's a note, not a question.
 */
export function notIncluded(state: DraftState): string[] {
  const used = usedTables(state);
  const lines = [...notIncludedReasons(state).reasons].map(([table, why]) => ({
    line: `${table}${used.has(table) ? " (in the model)" : ""}: ${why.join("; ")}.`,
    used: used.has(table),
  }));
  return [...lines.filter((item) => !item.used), ...lines.filter((item) => item.used)].map(
    (item) => item.line,
  );
}

const usedTables = (state: DraftState) => new Set(datasetTables(state.draft.datasets));

/** A chosen table nothing keeps out: the assistant just didn't add it. */
const NOT_ADDED = "nothing stops it being added; ask the assistant to add it";

/** Each chosen table's reasons, and which tables are only missing unreadable columns. */
function notIncludedReasons(state: DraftState) {
  const chosen = chosenTables(state);
  const reasons = new Map<string, string[]>();
  const add = (table: string, reason: string) =>
    reasons.set(table, [...(reasons.get(table) ?? []), reason]);
  const blocked = new Set(
    state.schema.tables.filter((table) => tableBlocker(table)).map((table) => table.name),
  );
  // Versioned tables the app reads as current rows are included.
  const resolved = new Set(
    state.schema.tables.filter((table) => rowResolutionFor(table)).map((table) => table.name),
  );
  for (const issue of state.onboardingIssues ?? []) {
    const reason = notIncludedReason(issue.kind);
    if (
      chosen.has(issue.table) &&
      needsCore(issue.kind) &&
      reason &&
      !reasons.has(issue.table) &&
      !(resolved.has(issue.table) && (issue.kind === "versioned" || issue.kind === "grain")) &&
      // Stored states a merge measure can read are included.
      !(issue.kind === "aggregate-state" && !blocked.has(issue.table))
    )
      add(issue.table, reason);
  }
  const used = usedTables(state);
  const columnsOnly = new Set<string>();
  for (const table of state.schema.tables) {
    if (!chosen.has(table.name)) continue;
    if (feedsDiscoveredTable(state.schema, table)) {
      add(
        table.name,
        `only fills ${table.engineMetadata!.target}, so its data is modelled through that table`,
      );
      continue;
    }
    const blocker = tableBlocker(table);
    if (blocker && !reasons.has(table.name)) add(table.name, blocker);
    if (!used.has(table.name) && !reasons.has(table.name)) add(table.name, NOT_ADDED);
    const skipped = table.columns
      // Named tuples are read through their elements.
      .filter(
        (column) =>
          !column.supported && !mergeableStateOf(column.type) && !tupleElementsOf(column).length,
      )
      .map((column) => column.name);
    // Only worth saying for a table the model uses; a table left out says why instead.
    if (skipped.length && used.has(table.name)) {
      if (!reasons.has(table.name)) columnsOnly.add(table.name);
      add(
        table.name,
        skipped.length === 1
          ? `column ${skipped[0]} uses a format the model can't read yet`
          : `columns ${skipped.join(", ")} use formats the model can't read yet`,
      );
    }
  }
  return { reasons, columnsOnly };
}

function chosenTables(state: DraftState) {
  return new Set(
    state.setupAnswers?.tables?.length
      ? state.setupAnswers.tables
      : datasetTables(state.draft.datasets),
  );
}

/** How many of the tables the member chose became datasets. */
export function setupCoverage(state: DraftState) {
  const chosen = chosenTables(state);
  const used = usedTables(state);
  return { chosen: chosen.size, used: [...chosen].filter((table) => used.has(table)).length };
}

/**
 * The line the note leads with. When every chosen table became a dataset,
 * there is no "rest": say what's partly missing instead.
 */
export function notIncludedSummary(state: DraftState): string | null {
  const { reasons, columnsOnly } = notIncludedReasons(state);
  if (!reasons.size) return null;
  const { chosen, used } = setupCoverage(state);
  const count = reasons.size;
  if (used < chosen)
    return `${used} of ${chosen} table${chosen === 1 ? "" : "s"} you chose ${used === 1 ? "is" : "are"} in the model so far`;
  const all =
    chosen === 1 ? "Your table became a dataset." : `All ${chosen} tables became datasets.`;
  const which = chosen === 1 ? "It" : String(count);
  if (columnsOnly.size === count)
    return `${all} ${which} ${count === 1 ? "has" : "have"} columns the model can't read yet`;
  return `${all} ${which} ${count === 1 ? "isn't" : "aren't"} fully included yet`;
}

export function NotIncluded({ state }: { state: DraftState }) {
  const lines = notIncluded(state);
  const summary = notIncludedSummary(state);
  if (!lines.length || !summary) return null;
  return <StepsDisclosure summary={summary} steps={lines.map((label) => ({ label, ok: false }))} />;
}
