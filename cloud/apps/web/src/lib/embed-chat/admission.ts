import type { AnalysisOwner } from "@/lib/analyses/store";
import type { PlanLimitRefusal } from "@/lib/billing/plan-limits";
import { resolveEmbedLimits } from "@/lib/embed-access/schemas";
import type { EmbedLimits } from "@/lib/embed-access/types";
import {
  DEFAULT_TENANT_TOKENS_PER_MONTH,
  tokenLimitReached,
  type EmbedChatTokenCaps,
  type EmbedUsageLimit,
} from "./limits";
import type * as UsageStore from "./usage-store";

/** Whether one end-user message may reach the model, and what it then spends against. */
export type EmbedMessageAdmission =
  | {
      readonly ok: true;
      readonly organizationId: string;
      readonly caps: EmbedChatTokenCaps;
      readonly metering: typeof UsageStore;
    }
  /** The project is gone. */
  | { readonly ok: false; readonly refusal: "not-found" }
  /** The provider's plan: `code` is for their Logs, never for the end user. */
  | { readonly ok: false; readonly refusal: "unavailable"; readonly code: string }
  /** One of the end user's or the tenant's limits. */
  | { readonly ok: false; readonly refusal: "usage-limit"; readonly limit: EmbedUsageLimit };

export interface EmbedMessageAdmissionDependencies {
  /** Message reservations and token counts. */
  readonly usageStore?: typeof UsageStore;
  /** The organisation's AI credit admission; `checkAiCredit` when omitted. */
  readonly checkAiCredit?: (organizationId: string, now: Date) => Promise<PlanLimitRefusal | null>;
}

/**
 * Admits one end-user message to the managed assistant, wherever it was sent
 * from (a thread in the embed, or MCP's `ask`). The provider's AI credit and
 * the tenant's monthly token cap are read first, so a refusal costs no
 * message; then the message is reserved against the end user's and the
 * tenant's daily limits before the model runs, so a refused, failed or
 * abandoned turn still counts.
 */
export async function admitEmbedMessage(
  owner: AnalysisOwner,
  permissionSetLimits: Partial<EmbedLimits>,
  now: () => Date,
  dependencies: EmbedMessageAdmissionDependencies = {},
): Promise<EmbedMessageAdmission> {
  const limits = resolveEmbedLimits(permissionSetLimits);
  const metering = dependencies.usageStore ?? (await import("./usage-store"));
  const usage = await metering.readChatUsage(
    { projectId: owner.projectId, tenantKey: owner.tenantKey },
    now(),
  );
  if (!usage) return { ok: false, refusal: "not-found" };
  // One AI credit pool with the provider's the app's chats.
  const credit = await (
    dependencies.checkAiCredit ?? (await import("@/lib/billing/plan-enforcement")).checkAiCredit
  )(usage.organizationId, now());
  if (credit) return { ok: false, refusal: "unavailable", code: credit.code };
  // The provider's own cap on each of their customers (Customer access).
  const caps = {
    tenantTokensPerMonth: usage.tenantTokensPerMonth ?? DEFAULT_TENANT_TOKENS_PER_MONTH,
  };
  const capped = tokenLimitReached(usage, caps);
  if (capped) return { ok: false, refusal: "usage-limit", limit: capped };
  const refused = await metering.reserveMessage(owner, usage.organizationId, limits, now());
  if (refused) return { ok: false, refusal: "usage-limit", limit: refused };
  return { ok: true, organizationId: usage.organizationId, caps, metering };
}
