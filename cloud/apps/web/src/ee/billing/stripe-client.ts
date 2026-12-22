import Stripe from "stripe";

import { stripeBillingConfig, type StripeBillingConfig } from "./stripe-config";
import { instanceHasEntitlement } from "@/lib/entitlements/instance";

let cached: { readonly key: string; readonly client: Stripe } | null = null;

/**
 * The Stripe client, created on first use so a build or a deployment without
 * `STRIPE_SECRET_KEY` never instantiates one. `null` when billing is off,
 * and always on a self-hosted instance (decision 0034): every billing route
 * reads this first and answers 404.
 */
export function stripeBilling(): { config: StripeBillingConfig; stripe: Stripe } | null {
  if (!instanceHasEntitlement("cloud-billing")) return null;
  const config = stripeBillingConfig();
  if (!config) return null;
  if (cached?.key !== config.secretKey) {
    cached = {
      key: config.secretKey,
      client: new Stripe(config.secretKey, {
        appInfo: { name: "hypequery-cloud" },
        maxNetworkRetries: 2,
        timeout: 20_000,
      }),
    };
  }
  return { config, stripe: cached.client };
}
