import type { ClickHouseConnection } from "@/lib/clickhouse/stored-connection";
import type { SemanticDraft } from "@/lib/semantic-draft/draft/draft-record";
import type { HistoryConsent } from "@hypequery/onboard-engine/query-history";
import { inspectQueryHistory } from "@hypequery/onboard-engine/query-history";
import { withGrainFindings } from "@hypequery/onboard-engine/grain-checks";
import { verifyGrainChecks } from "@hypequery/onboard-engine/grain-check-runner";
import { verifyColumnSemantics } from "@hypequery/onboard-engine/column-semantics-runner";
import { mergeColumnSemantics } from "@hypequery/onboard-engine/column-semantics";
import { verifyMeasureFindings } from "@hypequery/onboard-engine/measure-findings-runner";
import { withMeasureFindings } from "@hypequery/onboard-engine/measure-findings";
import { verifyMeasures } from "@hypequery/onboard-engine/measure-checks";
import { verifyJoinCandidates } from "@hypequery/onboard-engine/join-candidate-runner";
import { tableSourceOf } from "@hypequery/onboard-engine/table-source";
import {
  declaredJoinHints,
  withJoinCandidateReport,
} from "@/lib/semantic-draft/checks/join-candidate-acceptance";
import { authorizedHistoryJoinHints } from "../evidence/history-join-hints";
import type { RunCell } from "./state";
import { queryClickHouse } from "@/lib/clickhouse/test-connection";
type Outcome = {
  schema: SemanticDraft["schema"];
  status: "passed" | "finding" | "observed" | "skipped";
  reason: string;
};
/** Every result is observational. This function has no model/decision/acceptance writer. */
export async function produceCell(
  cell: RunCell,
  draft: SemanticDraft,
  credentials: ClickHouseConnection,
  consent: HistoryConsent,
  organizationId: string,
  tables: readonly string[],
): Promise<Outcome> {
  switch (cell.check) {
    case "grain": {
      const checked = await verifyGrainChecks(credentials, queryClickHouse, draft.schema, [
        cell.table!,
      ]);
      const schema = withGrainFindings(checked, [
        ...(draft.schema.grainChecks ?? []).filter((check) => check.table !== cell.table),
        ...(checked.grainChecks ?? []),
      ]);
      const checks =
        schema.grainChecks?.filter(
          (check) => check.table === cell.table && check.applicable !== false,
        ) ?? [];
      return {
        schema,
        status: checks.some((check) => check.status === "finding")
          ? "finding"
          : checks.some((check) => check.status === "passed")
            ? "observed"
            : "skipped",
        reason: checks.length
          ? "Bounded grain observations; agreement is not full-table verification."
          : "No versioned-row grain check applies to this source.",
      };
    }
    case "semantics": {
      const report = await verifyColumnSemantics(
        credentials,
        queryClickHouse,
        draft.schema,
        draft.contract,
        [cell.table!],
        draft.schema.columnSemantics?.unitBindings ?? [],
      );
      report.requestedBy = undefined;
      // Mixed scales, snapshot tables and flag columns, measured on the same table.
      const measured = await verifyMeasureFindings(
        credentials,
        queryClickHouse,
        draft.schema,
        draft.contract,
        cell.table!,
        tables,
      );
      return {
        schema: {
          ...withMeasureFindings(draft.schema, cell.table!, measured.findings),
          columnSemantics: mergeColumnSemantics(
            draft.schema.columnSemantics,
            report,
            draft.contract,
          ),
        },
        status:
          measured.findings.length || report.observations.some((item) => item.status === "finding")
            ? "finding"
            : report.observations.some((item) => item.status === "observed")
              ? "observed"
              : "skipped",
        reason: "Sampled column meanings remain provisional; dictionary proof is customer-only.",
      };
    }
    case "measures": {
      // A SQL-sourced dataset reads no table to select, so the exact model can't be checked.
      if (
        draft.contract.datasets.some((dataset) => {
          const table = tableSourceOf(dataset);
          return table === undefined || !tables.includes(table);
        })
      )
        return {
          schema: draft.schema,
          status: "skipped",
          reason:
            "The model includes unselected sources. Select all model sources for exact-model verification.",
        };
      const checks = await verifyMeasures(
        credentials,
        queryClickHouse,
        draft.schema,
        draft.contract,
      );
      return {
        schema: { ...draft.schema, measureChecks: checks },
        status: checks.some((check) => check.outcome === "failed")
          ? "finding"
          : checks.length &&
              checks.every((check) => check.outcome === "passed" || check.applicable === false)
            ? "passed"
            : "skipped",
        reason:
          "Current-model independent checks; missing or unsupported proof remains unverified.",
      };
    }
    case "history": {
      if (!consent.enabled)
        return {
          schema: draft.schema,
          status: "skipped",
          reason: "Query history is disabled; no history read was attempted.",
        };
      const report = await inspectQueryHistory(credentials, queryClickHouse, draft.schema, consent);
      return {
        schema: { ...draft.schema, queryHistory: report },
        status: report.status === "observed" ? "observed" : "skipped",
        reason:
          report.status === "observed"
            ? "Opted-in query history is observed, not verified."
            : "Query history could not establish observations within its budget.",
      };
    }
    case "joins": {
      const report = await verifyJoinCandidates(
        credentials,
        queryClickHouse,
        draft.schema,
        tables,
        [
          ...declaredJoinHints(draft.contract),
          ...(await authorizedHistoryJoinHints(organizationId, draft)),
        ],
      );
      report.candidates = report.candidates.map((candidate) => {
        const old = draft.schema.joinCandidates?.candidates.find(
          (item) => item.id === candidate.id && item.fingerprint === candidate.fingerprint,
        );
        return old?.decision ? { ...candidate, decision: old.decision } : candidate;
      });
      return {
        schema: withJoinCandidateReport(draft.schema, report),
        status: report.candidates.some((candidate) => candidate.outcome === "proposed")
          ? "finding"
          : "skipped",
        reason:
          "Measured relationship proposals require explicit acceptance; no relationships were added.",
      };
    }
    case "anchor":
      return {
        schema: draft.schema,
        status: "skipped",
        reason:
          "Anchor checks require an explicit binding and current member gateway session on a matching staged draft. Run the interactive anchor check.",
      };
  }
}
