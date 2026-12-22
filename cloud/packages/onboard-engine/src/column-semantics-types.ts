import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import { type SampleScope } from "./bounded-sample";

export type UnitBinding = { dataset: string; measure: string; column: string };

export type Dataset = ProtocolDeploymentContractAnyVersion["datasets"][number];

export const COLUMN_SEMANTICS_LIMITS = {
  queries: 30,
  columns: 1000,
  observations: 200,
  rows: 10_000,
  values: 100,
  timeoutMs: 1500,
  deadlineMs: 15_000,
  maxBytes: 32768,
} as const;

export type ColumnRoleHint = {
  table: string;
  column: string;
  candidates: { role: string; score: number; evidence: string }[];
  ambiguous: boolean;
  kind: "metadata-hint";
};

export type SemanticGroup = {
  value: string | null;
  rows: number;
  aggregate: string;
  populatedRows: number;
  rowSharePercent: number;
};

export type SemanticObservation = {
  id: string;
  fingerprint: string;
  table: string;
  column: string;
  dataset?: string;
  measure?: string;
  /** T1: the most currencies any one tenant uses, within a bounded sample. */
  check: "dictionary" | "M3" | "M4" | "T1";
  status: "observed" | "finding" | "skipped";
  reason: string;
  scope: SampleScope | null;
  groups: SemanticGroup[];
  sampledRows: number;
  sampledDistinct: number;
  truncated: boolean;
  variants: string[][];
  enumLabels?: Record<string, string>;
  /** T1 only: counts, never tenant values. */
  perTenant?: { column: string; tenants: number; maxDistinct: number };
  proof: {
    sql: string;
    at: string;
    result: { sampledRows: number; sampledDistinct: number; groups: SemanticGroup[] };
  } | null;
};

export type ColumnSemantics = {
  fingerprint: string;
  sourceFingerprint: string;
  unitBindings: UnitBinding[];
  requestedBy?: string;
  checkedAt: string;
  tables: string[];
  roles: ColumnRoleHint[];
  observations: SemanticObservation[];
  additivity: {
    dataset: string;
    measure: string;
    kind: "additive" | "non-additive" | "possible-semi-additive" | "unknown";
    basis: "aggregation" | "metadata-hint" | "sample";
    reason: string;
  }[];
  queries: number;
  unprofiledColumns: number;
  unprofiledChecks: number;
};
