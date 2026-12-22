export const REPLAY_LIMITS = { queries: 3, rows: 50, offset: 500, durationMs: 10_000 } as const;
export type ReplayResult = {
  readonly dataset: string;
  readonly published: { readonly status: number | null; readonly rows: number | null };
  readonly draft: { readonly status: number | null; readonly rows: number | null };
  /** `truncated`: a full page may be an arbitrary subset of the result, so it is not compared. */
  readonly outcome: "same" | "different" | "truncated" | "not-compared";
};
export type ReplayReport = {
  readonly results: readonly ReplayResult[];
  readonly selected: number;
  readonly stopped: boolean;
};
