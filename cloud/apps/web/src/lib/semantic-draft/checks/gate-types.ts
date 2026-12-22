import type { MeasureCheck } from "@hypequery/onboard-engine/measure-checks";

export type GateId = "protocol" | "schema" | "copy" | "execution" | "discovery";
export type GateIssue = { readonly path: string; readonly message: string };
export type GateResult = {
  readonly gate: GateId;
  readonly ok: boolean;
  readonly issues: readonly GateIssue[];
  /** Customer-only proof: provider tools explicitly summarize gate/ok/issues only. */
  readonly measureChecks?: readonly MeasureCheck[];
  /** ClickHouse couldn't be reached: says nothing about the model, so retry rather than fix. */
  readonly unreachable?: boolean;
  /** ClickHouse refused access to a table: the fix is the user's grants, not the model. */
  readonly accessDenied?: boolean;
};
