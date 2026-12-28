import type { HeldMeasure } from "@/lib/semantic-draft/eligibility/partial-selection";
import type { GateResult } from "@/lib/semantic-draft/checks/gate-types";

export type PublishState = {
  gates: GateResult[];
  draftIdentity: string | null;
  expectedRevision: string | null;
  canPublish: boolean;
  /** Measures that pass the checks but can't publish yet, and why. */
  heldMeasures?: readonly HeldMeasure[];
};
export type CopyPatch = { label?: string; description?: string; synonyms?: string[] };
export type CopyKind = "dataset" | "dimension" | "measure" | "filter";

export type Item = {
  kind: CopyKind;
  name: string;
  label?: string;
  description?: string;
  synonyms?: readonly string[];
  currency?: string;
  unit?: string;
  examples?: readonly string[];
};
