import type { AnchorSearchReport } from "./anchor-search";
import type { MeasureConfirmation } from "./measure-confirmations";
import type { NumberCheck } from "./number-checks";

/**
 * The app's own evidence on a discovered schema, added to the onboarding
 * engine's `DiscoveredSchema` by declaration merging. The engine strips these
 * at the provider boundary (`schemaForAssistant`) without knowing their types.
 */
declare module "@hypequery/onboard-engine/introspection" {
  interface DiscoveredSchema {
    anchorSearch?: AnchorSearchReport;
    /** Members' answers to "does this number look right?"; customer-only, not provider context. */
    numberChecks?: readonly NumberCheck[];
    /** Members' decisions to publish measures the app cannot verify; not provider context. */
    readonly measureConfirmations?: readonly MeasureConfirmation[];
  }
}
