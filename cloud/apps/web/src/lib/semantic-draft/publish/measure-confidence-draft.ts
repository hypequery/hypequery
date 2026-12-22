import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { measureCheckFingerprint } from "@hypequery/onboard-engine/measure-checks";
import { tableSourceOf } from "@hypequery/onboard-engine/table-source";
import type { OnboardingEntry } from "@/lib/semantic-draft/ledger/ledger";
import { onboardingIssues } from "@/lib/semantic-draft/issues/issues";
import { numberFindings, type NumberFinding } from "@/lib/semantic-draft/evidence/number-findings";
import { plainHeldReason } from "../checks/held-reasons";
import { measureConfirmationFingerprint } from "../checks/measure-confirmations";
import {
  scoreMeasure,
  withInputs,
  type CheckSignal,
  type MeasureConfidence,
} from "../checks/measure-confidence";
import {
  assumptionsOf,
  failedCheckReason,
  relevantEntries,
} from "../ledger/measure-confidence-ledger";
import type { PublicationSelection } from "../eligibility/partial-selection";
import { publicationEligibility } from "../eligibility/publication-eligibility";
import type { SemanticDraft } from "../draft/draft-record";

// Held reasons about checks that didn't run (or a held input); anything else that
// holds a measure, such as an unresolved finding or a failing gate, needs review.
const CHECK_REASON =
  /^(?:[MSJG]\d\b|Relationship \S+ has no current passed|Depends on held measure)/;

const VERSIONED = new Set([
  "ReplacingMergeTree",
  "CollapsingMergeTree",
  "VersionedCollapsingMergeTree",
]);

/**
 * Whether a table keeps several versions of a row until ClickHouse merges them.
 * Undefined for a SQL source, which reads no table the app can inspect.
 */
function keepsVersions(schema: DiscoveredSchema, source: string | undefined) {
  if (source === undefined) return false;
  const table = schema.tables.find((item) => item.name === source);
  const family =
    table?.engineMetadata?.family ?? table?.engine?.replace(/^(?:Shared|Replicated)/, "");
  return VERSIONED.has(family ?? "");
}

/** Check signals for one draft measure, from its current check cells and partial selection. */
export function draftChecks(input: {
  cells: DiscoveredSchema["measureChecks"];
  held?: PublicationSelection["held"][number];
  ready?: PublicationSelection["ready"][number];
  /**
   * The source keeps row versions (replacing or collapsing): duplicates sit in
   * recent unmerged parts a sorted sample can miss, so a sample pass needs a look.
   */
  versioned?: boolean;
}): CheckSignal[] {
  const cells = input.cells ?? [];
  const failed = cells.filter((cell) => cell.outcome === "failed");
  const signals: CheckSignal[] = failed.map((cell) => ({
    kind: "failed",
    reason: failedCheckReason(cell.check, cell.relationship),
  }));
  if (input.held)
    for (const reason of input.held.reasons) {
      if (failed.some((cell) => reason.endsWith(cell.reason))) continue;
      signals.push({
        kind: input.held.confirmable || CHECK_REASON.test(reason) ? "unchecked" : "blocked",
        reason: plainHeldReason(reason),
      });
    }
  else if (input.ready?.confirmed?.length)
    signals.push({
      kind: "unchecked",
      reason: "Not checked automatically; accepted on your team's confirmation.",
    });
  else {
    // Elsewhere a sample shows the same structural mistakes the whole table would
    // (duplicates, fan-out, inexact sums), so its pass stands as High.
    const sample = cells.find((cell) => cell.outcome === "passed" && cell.scope);
    if (sample?.scope && input.versioned)
      signals.push({
        kind: "partial",
        reason: `Checked on a sample of about ${sample.scope.rows.toLocaleString("en-US")} rows of a table that keeps row versions; duplicates can sit outside it.`,
      });
    if (cells.some((cell) => cell.outcome === "passed" && cell.withinTenant))
      signals.push({
        kind: "partial",
        reason: "Checked inside one customer's rows only, not every customer's.",
      });
  }
  return [...new Map(signals.map((signal) => [signal.reason, signal])).values()];
}

/**
 * Each draft measure's level, from the same selection that decides publishing,
 * with `reviewed` when a member's "Looks right" still matches the measure.
 */
export function draftMeasureConfidence(input: {
  contract: ProtocolDeploymentContractAnyVersion;
  schema: DiscoveredSchema;
  selection: PublicationSelection;
  ledger: readonly OnboardingEntry[];
  findings: readonly NumberFinding[];
}): MeasureConfidence[] {
  const { contract, schema, selection } = input;
  const fingerprint = measureCheckFingerprint(contract, schema);
  const scores = contract.datasets.flatMap((dataset) =>
    dataset.measures.map((measure): MeasureConfidence => {
      const key = `${dataset.name}.${measure.name}`;
      const same = <T extends { dataset: string; measure: string }>(item: T) =>
        item.dataset === dataset.name && item.measure === measure.name;
      const cells = (schema.measureChecks ?? []).filter(
        (cell) => same(cell) && cell.applicable && cell.fingerprint === fingerprint,
      );
      const confirmation = [...(schema.measureConfirmations ?? [])].reverse().find(same);
      const held = selection.held.find(same);
      const current =
        confirmation !== undefined &&
        confirmation.fingerprint ===
          measureConfirmationFingerprint(contract, schema, dataset.name, measure.name);
      const scored = scoreMeasure({
        dataset,
        measure,
        checks: draftChecks({
          cells,
          held,
          ready: selection.ready.find(same),
          versioned: keepsVersions(schema, tableSourceOf(dataset)),
        }),
        openFindings: input.findings
          .filter((finding) => !finding.addressed && finding.measures.includes(key))
          .map((finding) => finding.summary.replaceAll("`", "")),
        assumptions: assumptionsOf(relevantEntries(input.ledger, dataset, measure.name)),
      });
      // An Owner's or Admin's confirmation counts as verification (decision 0014,
      // 2026-11-20); it never clears Needs review (a failed check or an open finding).
      const vouched = current && confirmation.byAdmin === true && scored.level !== "needs-review";
      return {
        dataset: dataset.name,
        measure: measure.name,
        confirmable: !held || held.confirmable,
        ...scored,
        ...(vouched
          ? { level: "high" as const, reasons: ["Confirmed by an Owner or Admin."] }
          : {}),
        ...(current ? { reviewed: true } : {}),
      };
    }),
  );
  return withInputs(contract, scores);
}

/** A stored draft's levels, against the selection publishing would make now. */
export function draftConfidence(
  draft: SemanticDraft,
  ledger: readonly OnboardingEntry[],
  selection: PublicationSelection = publicationEligibility(draft, ledger),
) {
  const issues = onboardingIssues(draft.schema, draft.contract, draft.onboardingResolutions);
  return draftMeasureConfidence({
    contract: draft.contract,
    schema: draft.schema,
    selection,
    ledger,
    findings: numberFindings(draft.schema, draft.contract, draft.businessProfile, issues),
  });
}
