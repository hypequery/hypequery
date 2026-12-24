/**
 * Where first-time setup is, as one value. The server facts (an answer to the
 * opening question, the analysis run, questions the evidence can't settle, a
 * started draft) are read fresh each render; what setup is doing about them
 * (saving, drafting, failed) is the reducer below. `setupPhase` combines them,
 * so every part of the conversation, and the auto-draft, reads the same phase.
 */
export type SetupRetry = "analyse" | "draft";

export type SetupActivity =
  | { kind: "idle" }
  /** Saving the chosen tables, then starting the analysis. */
  | { kind: "saving-tables" }
  /** Recording the answers to the pre-draft questions. */
  | { kind: "answering" }
  /** Saving the setup answers (`saving`), then the draft request is sent. */
  | { kind: "drafting"; saving: boolean }
  | { kind: "failed"; error: string; retry: SetupRetry };

export type SetupLocal = {
  activity: SetupActivity;
  /** The pre-draft questions were answered; they aren't asked again. */
  answered: boolean;
};

export type SetupEvent =
  | { type: "save-tables" }
  | { type: "analysis-started" }
  | { type: "answer" }
  | { type: "draft" }
  | { type: "draft-sent" }
  | { type: "fail"; error: string; retry: SetupRetry };

export const initialSetup: SetupLocal = { activity: { kind: "idle" }, answered: false };

export function setupReducer(state: SetupLocal, event: SetupEvent): SetupLocal {
  switch (event.type) {
    case "save-tables":
      return { ...state, activity: { kind: "saving-tables" } };
    case "analysis-started":
      return { ...state, activity: { kind: "idle" } };
    case "answer":
      return { answered: true, activity: { kind: "answering" } };
    case "draft":
      return { ...state, activity: { kind: "drafting", saving: true } };
    case "draft-sent":
      return { ...state, activity: { kind: "drafting", saving: false } };
    case "fail":
      return { ...state, activity: { kind: "failed", error: event.error, retry: event.retry } };
  }
}

export type SetupPhase =
  | { kind: "undescribed" }
  | { kind: "described" }
  | { kind: "analysing"; saving: boolean }
  | { kind: "analysed" }
  | { kind: "questions" }
  | { kind: "drafting"; saving: boolean }
  | { kind: "started" }
  | { kind: "failed"; error: string; retry: SetupRetry };

export function setupPhase(
  facts: {
    /** The opening question has an answer. */
    described: boolean;
    /** A current (not stale) analysis run exists. */
    running: boolean;
    /** The analysis completed and the draft state holds its results. */
    analysed: boolean;
    /** Questions the evidence can't settle, asked before the first draft. */
    asking: boolean;
    /** The conversation or the model has begun: setup has handed over. */
    started: boolean;
  },
  local: SetupLocal,
): SetupPhase {
  const { activity } = local;
  if (facts.started) return { kind: "started" };
  if (activity.kind === "failed")
    return { kind: "failed", error: activity.error, retry: activity.retry };
  if (activity.kind === "drafting") return { kind: "drafting", saving: activity.saving };
  if (activity.kind === "answering") return { kind: "drafting", saving: false };
  if (!facts.described) return { kind: "undescribed" };
  if (activity.kind === "saving-tables") return { kind: "analysing", saving: true };
  if (facts.analysed)
    return facts.asking && !local.answered ? { kind: "questions" } : { kind: "analysed" };
  if (facts.running) return { kind: "analysing", saving: false };
  return { kind: "described" };
}
