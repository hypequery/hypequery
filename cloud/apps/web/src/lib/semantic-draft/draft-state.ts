import type { HeldMeasure } from "@/lib/semantic-draft/eligibility/partial-selection";
import type { SetupAnswers } from "@/lib/semantic-draft/setup/setup-answers";
import type { OnboardingIssue } from "@/lib/semantic-draft/issues/issues";
import type { NumberFinding } from "@/lib/semantic-draft/evidence/number-findings";
import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import type { GateResult } from "@/lib/semantic-draft/checks/gate-types";
import type { BusinessProfile } from "@/lib/semantic-draft/draft/business-profile";

export type Draft = ProtocolDeploymentContractAnyVersion;
/** GET /api/semantic-draft, and the PATCH/POST responses of the same shape. */
export type DraftState = {
  deploymentDraftId: string;
  name: string;
  revision: number;
  draft: Draft;
  schema: DiscoveredSchema;
  businessProfile: BusinessProfile;
  setupAnswers?: SetupAnswers | null;
  onboardingIssues?: readonly OnboardingIssue[];
  /** Findings that change a number; absent from older responses. */
  numberFindings?: readonly NumberFinding[];
  resetPhrase: string;
  managedBy: "code" | "chat" | null;
  onboardingDeployment?: "code" | "ui";
  /** Why the assistant can't answer on this instance (no API key); absent or null when it can. */
  assistantUnavailable?: string | null;
  /** Datasets a member confirmed as shared with every customer, and the column it was about. */
  sharedDatasets?: Readonly<Record<string, { readonly column: string }>>;
  archived: boolean;
  canReset: boolean;
  /**
   * An Owner or Admin: their confirmation of a measure counts as verification
   * (decision 0014, 2026-11-20), so setup offers "Confirm as correct".
   */
  canVerifyMeasures?: boolean;
  /** Gates 1–3; the full five come from "Run checks". */
  gates: GateResult[];
  /**
   * Measures held for want of a check, from stored checks that still stand for
   * this model (confirmations applied). Absent when the checks must run first.
   */
  heldMeasures?: readonly Pick<HeldMeasure, "dataset" | "measure" | "reasons" | "confirmable">[];
  draftIdentity: string | null;
  /** The last Save, or the published version the draft was copied from. */
  savedContract: Draft;
  /** What is live now (null before the first publish); absent from older responses. */
  liveContract?: Draft | null;
  /** The documents (business context, KPIs, glossary) differ from the live ones; absent from older responses. */
  documentsChanged?: boolean;
  everSaved: boolean;
};
