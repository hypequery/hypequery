import type { OrganizationPlan } from "@/lib/billing/plan-catalog";

/**
 * Stripe configuration for $-02 (decision 0014 §7). Prices live in Stripe, not
 * in the catalog: each paid plan has a monthly and an annual price, named here
 * by their Stripe price IDs. Billing is off when the secret key is unset, and
 * each checkout option is off when its price is unset, so a deployment
 * without Stripe behaves exactly as before.
 */

export type PaidPlan = Exclude<OrganizationPlan, "beta" | "self_hosted">;
export type BillingInterval = "month" | "year";

export const PAID_PLANS: readonly PaidPlan[] = ["starter", "pro"];
export const BILLING_INTERVALS: readonly BillingInterval[] = ["month", "year"];

/**
 * The environment variable holding each price. Named by what the plan is sold
 * as (Build is `starter`, Scale is `pro`) so they match the Stripe products.
 */
export const STRIPE_PRICE_ENV: { readonly [Plan in PaidPlan]: Record<BillingInterval, string> } = {
  starter: { month: "STRIPE_PRICE_BUILD_MONTHLY", year: "STRIPE_PRICE_BUILD_ANNUAL" },
  pro: { month: "STRIPE_PRICE_SCALE_MONTHLY", year: "STRIPE_PRICE_SCALE_ANNUAL" },
};

export type StripePrice = {
  readonly plan: PaidPlan;
  readonly interval: BillingInterval;
  readonly priceId: string;
};

export type StripeBillingConfig = {
  readonly secretKey: string;
  /** Unset leaves the webhook off while Checkout and the portal still work. */
  readonly webhookSecret: string | null;
  readonly prices: readonly StripePrice[];
};

type Environment = Readonly<Record<string, string | undefined>>;

function value(environment: Environment, name: string) {
  const raw = environment[name]?.trim();
  return raw ? raw : null;
}

/** `null` when billing is off (no `STRIPE_SECRET_KEY`). */
export function stripeBillingConfig(
  environment: Environment = process.env,
): StripeBillingConfig | null {
  const secretKey = value(environment, "STRIPE_SECRET_KEY");
  if (!secretKey) return null;
  const prices: StripePrice[] = [];
  for (const plan of PAID_PLANS) {
    for (const interval of BILLING_INTERVALS) {
      const priceId = value(environment, STRIPE_PRICE_ENV[plan][interval]);
      if (priceId) prices.push({ plan, interval, priceId });
    }
  }
  return {
    secretKey,
    webhookSecret: value(environment, "STRIPE_WEBHOOK_SECRET"),
    prices,
  };
}

export function priceFor(
  config: StripeBillingConfig,
  plan: PaidPlan,
  interval: BillingInterval,
): string | null {
  return config.prices.find((p) => p.plan === plan && p.interval === interval)?.priceId ?? null;
}

/** The plan and interval a configured price sells, or `null` for any other price. */
export function planForPrice(
  config: StripeBillingConfig,
  priceId: string | null | undefined,
): StripePrice | null {
  if (!priceId) return null;
  return config.prices.find((p) => p.priceId === priceId) ?? null;
}

export function isPaidPlan(value: unknown): value is PaidPlan {
  return (PAID_PLANS as readonly unknown[]).includes(value);
}

export function isBillingInterval(value: unknown): value is BillingInterval {
  return (BILLING_INTERVALS as readonly unknown[]).includes(value);
}
