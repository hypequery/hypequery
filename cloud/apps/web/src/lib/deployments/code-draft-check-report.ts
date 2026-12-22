/** The result of the number checks on a code-authored draft release (`code-draft-checks.ts`). */
export type CodeDraftCheckItem = {
  readonly dataset: string;
  readonly measure: string;
  /** M1, M2, J1, S1, a grain check (G2, G3, M6), or "uses" for a derived measure. */
  readonly check: string;
  readonly relationship?: string;
  readonly reason: string;
};

export type CodeDraftCheckReport = {
  readonly releaseIdentity: string;
  readonly checkedAt: string;
  /** `unavailable`: the app couldn't reach or read ClickHouse, so nothing was checked. */
  readonly status: "checked" | "unavailable";
  readonly reason?: string;
  /** Block promotion. */
  readonly failures: readonly CodeDraftCheckItem[];
  /** Shown, not blocking: checks that didn't run or have no verifier here. */
  readonly unverified: readonly CodeDraftCheckItem[];
  /** Measures with no failure and no unverified check. */
  readonly passed: number;
};
