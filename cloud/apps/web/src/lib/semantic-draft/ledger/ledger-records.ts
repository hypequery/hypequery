import { columnSemanticsEntries } from "./column-semantics-ledger";
import { anchorLedgerEntries } from "./anchor-ledger-records";
import { numberCheckLedgerEntries } from "./number-check-ledger-records";
import { measureCheckFingerprint } from "@hypequery/onboard-engine/measure-checks";
import { joinLedgerEntries } from "./join-ledger-records";
import { createHash } from "node:crypto";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import { onboardingIssues, type OnboardingResolution } from "../issues/issues";
import type { OnboardingEntry } from "./ledger";
import { measureConfirmationFingerprint } from "@/lib/semantic-draft/checks/measure-confirmations";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
/** Changes to types, engines or keys invalidate decisions even when sampled values match. */
export function schemaFingerprint(schema: DiscoveredSchema, table: string) {
  const found = schema.tables.find((candidate) => candidate.name === table);
  return hash([
    schema.database,
    found?.name,
    found?.engine,
    found?.engineMetadata,
    found?.sortingKey,
    found?.primaryKey,
    found?.partitionKey,
    found?.columns.map((column) => [column.name, column.type]),
  ]);
}

/** Some dataset over this table reads its raw rows rather than current rows. */
const readsRawRows = (contract: ProtocolDeploymentContractAnyVersion, table: string) =>
  contract.datasets.some((dataset) => dataset.source === table && !dataset.rowResolution);

export function draftLedgerEntries(
  schema: DiscoveredSchema,
  contract: ProtocolDeploymentContractAnyVersion,
  resolutions: readonly OnboardingResolution[],
  at = new Date().toISOString(),
): OnboardingEntry[] {
  const issues = onboardingIssues(schema, contract, resolutions);
  const seal = (entry: Omit<OnboardingEntry, "id">): OnboardingEntry => ({
    ...entry,
    id: hash({ ...entry, recordedAt: undefined }),
  });
  const facts = issues.map((issue) =>
    seal({
      logicalKey: `finding:${issue.id}`,
      kind: "fact",
      claim: issue.finding,
      evidence:
        issue.evidence === "sample"
          ? "Bounded discovery sample; not full-table verification."
          : "Discovered ClickHouse metadata; not independent measure verification.",
      proof: null,
      confidence: "medium",
      impact: issue.effect,
      appliesTo: { tables: [issue.table], measures: [] },
      status: "active",
      fingerprint: hash([schemaFingerprint(schema, issue.table), issue.fingerprint]),
      recordedAt: at,
      // Proof that raw rows are one per record, needed only while a dataset still reads raw rows;
      // one read as current rows resolves the versions itself.
      ...(issue.kind === "versioned" && readsRawRows(contract, issue.table)
        ? { requiredChecks: ["G3"] }
        : {}),
    }),
  );
  const latest = new Map(resolutions.map((resolution) => [resolution.issueId, resolution]));
  const decisions = [...latest.values()].map((resolution) => {
    const issue = issues.find((candidate) => candidate.id === resolution.issueId);
    const stale =
      !issue ||
      issue.fingerprint !== resolution.fingerprint ||
      resolution.schemaFingerprint !== schemaFingerprint(schema, resolution.table);
    return seal({
      logicalKey: `decision:${resolution.issueId}`,
      kind: resolution.kind,
      claim: resolution.alternative ?? resolution.claim,
      evidence: "Explicit onboarding answer recorded by a project member.",
      proof: null,
      confidence: stale || resolution.hold ? "low" : "medium",
      impact: resolution.hold
        ? "Dependent measures remain held."
        : "Business definition chosen; data verification is still required.",
      appliesTo: { tables: [resolution.table], measures: [] },
      status: stale ? "stale" : "active",
      fingerprint: hash([schemaFingerprint(schema, resolution.table), resolution.fingerprint]),
      recordedAt: resolution.recordedAt,
    });
  });
  const currentFingerprint = measureCheckFingerprint(contract, schema);
  const measureEntries = (schema.measureChecks ?? [])
    .filter((check) => check.applicable)
    .map((check) => {
      const stale = check.fingerprint !== currentFingerprint;
      return seal({
        logicalKey: `measure:${check.dataset}.${check.measure}:${check.check}${check.relationship ? `:${check.relationship}` : ""}`,
        kind: "fact",
        claim: `${check.check}${check.relationship ? ` (${check.relationship})` : ""}: ${check.reason}`,
        evidence: `${
          check.withinTenant
            ? "Server-computed verification inside one sampled tenant, filtered as API requests are; other tenants were not checked."
            : check.scope
              ? `Server-computed verification on a fixed sample of about ${check.scope.rows} rows in sort-key order, not the whole table.`
              : "Server-computed complete bounded verification."
        } Detailed results are customer-only.`,
        proof: check.proof,
        // A sample or one tenant agreeing is evidence, not proof for the whole table.
        confidence:
          stale || check.outcome === "failed"
            ? "low"
            : check.outcome === "passed" && check.proof && !check.scope && !check.withinTenant
              ? "high"
              : "medium",
        impact:
          check.outcome === "failed"
            ? "The routes differ; review the measured impact before publishing."
            : check.outcome === "skipped"
              ? "Verification is incomplete; this measure needs review."
              : check.withinTenant
                ? "The checked routes agree inside one sampled tenant; other tenants were not checked."
                : check.scope
                  ? "The checked routes agree on a sample of the table; rows outside it were not checked."
                  : "The checked routes agree within their stated scope.",
        appliesTo: { tables: [], measures: [`${check.dataset}.${check.measure}`] },
        status: stale ? "stale" : "active",
        fingerprint: check.fingerprint,
        recordedAt: check.proof?.at ?? at,
        check: {
          id: check.check,
          outcome: check.outcome,
          ...(check.relationship ? { relationship: check.relationship } : {}),
          applicable: true,
          ...(check.outcome === "skipped" ? { reason: check.reason } : {}),
        },
      });
    });
  const checks = (schema.grainChecks ?? [])
    .filter((check) => check.applicable !== false)
    .map((check) =>
      seal({
        logicalKey: `grain:${check.id}:${check.table}`,
        kind: "fact",
        claim: check.summary,
        evidence: `Bounded ${check.scope.kind} check; never full-table or measure verification.${check.reason ? ` ${check.reason}` : ""}`,
        proof: check.proof
          ? {
              sql: check.proof.sql,
              result: {
                ...check.proof.result,
                scope: check.scope,
                ...(check.examples ? { examples: check.examples } : {}),
              },
              at: check.checkedAt,
            }
          : null,
        confidence: check.status === "skipped" ? "low" : "medium",
        impact:
          check.id === "M6" && check.status === "finding"
            ? "Row counts of this table include repeated events; count distinct event ids instead."
            : "Related totals remain provisional until independent current-row and measure checks pass.",
        appliesTo: { tables: [check.table], measures: [] },
        status: "active",
        fingerprint: schemaFingerprint(schema, check.table),
        recordedAt: check.checkedAt,
        check: {
          id: check.id,
          outcome: check.status === "finding" ? "failed" : check.status,
          ...(check.status === "skipped" && check.reason ? { reason: check.reason } : {}),
        },
      }),
    );
  // Latest confirmation per measure; a changed measure or table makes it stale, never valid.
  const confirmations = [
    ...new Map(
      (schema.measureConfirmations ?? []).map((item) => [`${item.dataset}.${item.measure}`, item]),
    ).values(),
  ].map((confirmation) => {
    const stale =
      confirmation.fingerprint !==
      measureConfirmationFingerprint(contract, schema, confirmation.dataset, confirmation.measure);
    // An Owner or Admin confirmed it: that counts as verification (decision 0014, 2026-11-20).
    if (confirmation.byAdmin)
      return seal({
        logicalKey: `confirmation:${confirmation.dataset}.${confirmation.measure}`,
        kind: "decision",
        claim: confirmation.checks.length
          ? `An Owner or Admin confirmed this measure, covering ${confirmation.checks.join(", ")}.`
          : "An Owner or Admin reviewed this measure and confirmed it is right.",
        evidence:
          "Explicit confirmation by an Owner or Admin, which counts as verification; it lapses when the measure or its data changes.",
        proof: null,
        confidence: "high",
        impact: "Answers using this measure are treated as verified.",
        appliesTo: { tables: [], measures: [`${confirmation.dataset}.${confirmation.measure}`] },
        status: stale ? "stale" : "active",
        fingerprint: confirmation.fingerprint,
        recordedAt: confirmation.at,
        adminConfirmation: { checks: [...confirmation.checks] },
      });
    // No checks confirmed: a member reviewed a measure that passes ("Looks right", C2).
    if (!confirmation.checks.length)
      return seal({
        logicalKey: `confirmation:${confirmation.dataset}.${confirmation.measure}`,
        kind: "decision",
        claim: "A member reviewed this measure's definition and said it looks right.",
        evidence: "Explicit review recorded by a project member; not independent verification.",
        proof: null,
        confidence: "medium",
        impact: "Its checks stand as recorded; the review confirms what it is meant to count.",
        appliesTo: { tables: [], measures: [`${confirmation.dataset}.${confirmation.measure}`] },
        status: stale ? "stale" : "active",
        fingerprint: confirmation.fingerprint,
        recordedAt: confirmation.at,
      });
    return seal({
      logicalKey: `confirmation:${confirmation.dataset}.${confirmation.measure}`,
      kind: "decision",
      claim: `Published without independent verification of ${confirmation.checks.join(", ")}, on a member's confirmation.`,
      evidence:
        "Explicit confirmation recorded by a project member; hypequery has no check for this yet.",
      proof: null,
      confidence: "medium",
      impact:
        "Answers using this measure are not independently verified; treat them as provisional.",
      appliesTo: { tables: [], measures: [`${confirmation.dataset}.${confirmation.measure}`] },
      status: stale ? "stale" : "active",
      fingerprint: confirmation.fingerprint,
      recordedAt: confirmation.at,
    });
  });
  return [
    ...facts,
    ...decisions,
    ...checks,
    ...measureEntries,
    ...columnSemanticsEntries(schema, contract),
    ...joinLedgerEntries(schema, contract),
    ...anchorLedgerEntries(schema, contract),
    ...numberCheckLedgerEntries(schema, contract),
    ...confirmations,
  ];
}
