import { z } from "zod";
import { MAX_GATEWAY_LIMIT_VALUE } from "@/lib/config/shared-gateway-limits";
import { MAX_TENANT_TOKENS_PER_MONTH } from "@/lib/embed-chat/limits";

const limit = z.number().int().min(1).max(MAX_GATEWAY_LIMIT_VALUE).nullable();

/**
 * What Customer access sends for per-customer limits: the gateway rate and
 * daily quota and the embedded chat token allowance. Null keeps
 * the default.
 */
export const tenantLimitsInputSchema = z
  .object({
    requestsPerMinute: limit,
    dailyExecutions: limit,
    chatTokensPerMonth: z.number().int().min(1).max(MAX_TENANT_TOKENS_PER_MONTH).nullable(),
  })
  .strict();

export type CustomerLimits = z.infer<typeof tenantLimitsInputSchema>;
