import { describe, expect, it } from "vitest";

import { planForPrice, priceFor, stripeBillingConfig } from "./stripe-config";

const FULL = {
  STRIPE_SECRET_KEY: "sk_test_123",
  STRIPE_WEBHOOK_SECRET: "whsec_123",
  STRIPE_PRICE_BUILD_MONTHLY: "price_build_m",
  STRIPE_PRICE_BUILD_ANNUAL: "price_build_y",
  STRIPE_PRICE_SCALE_MONTHLY: "price_scale_m",
  STRIPE_PRICE_SCALE_ANNUAL: "price_scale_y",
};

describe("stripe billing config", () => {
  it("is off without a secret key, whatever else is set", () => {
    expect(stripeBillingConfig({})).toBeNull();
    expect(stripeBillingConfig({ ...FULL, STRIPE_SECRET_KEY: "  " })).toBeNull();
  });

  it("maps each plan and interval to its price, and back", () => {
    const config = stripeBillingConfig(FULL)!;
    expect(config.webhookSecret).toBe("whsec_123");
    expect(priceFor(config, "starter", "month")).toBe("price_build_m");
    expect(priceFor(config, "starter", "year")).toBe("price_build_y");
    expect(priceFor(config, "pro", "month")).toBe("price_scale_m");
    expect(priceFor(config, "pro", "year")).toBe("price_scale_y");
    expect(planForPrice(config, "price_scale_y")).toEqual({
      plan: "pro",
      interval: "year",
      priceId: "price_scale_y",
    });
    expect(planForPrice(config, "price_other")).toBeNull();
    expect(planForPrice(config, null)).toBeNull();
  });

  it("leaves an option off when its price is unset", () => {
    const config = stripeBillingConfig({
      STRIPE_SECRET_KEY: "sk_test_123",
      STRIPE_PRICE_BUILD_MONTHLY: "price_build_m",
    })!;
    expect(config.webhookSecret).toBeNull();
    expect(priceFor(config, "starter", "month")).toBe("price_build_m");
    expect(priceFor(config, "starter", "year")).toBeNull();
    expect(priceFor(config, "pro", "month")).toBeNull();
  });
});
