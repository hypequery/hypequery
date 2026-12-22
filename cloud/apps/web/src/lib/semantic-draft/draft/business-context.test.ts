import { describe, expect, it } from "vitest";
import {
  businessProfileToProtocolContext,
  protocolContextToBusinessProfile,
} from "./business-context";

describe("published business context", () => {
  it("turns the complete the app's profile into the public protocol document", () => {
    const context = businessProfileToProtocolContext({
      summary: " Grocery delivery ",
      industry: "Retail",
      businessModel: "Margin on orders",
      customers: "Households",
      audience: "Operations",
      goals: ["Reduce churn"],
      kpis: [{ name: "GMV", definition: "Gross merchandise value" }],
      glossary: [{ term: "active customer", meaning: "Ordered in 30 days" }],
      conventions: "UTC",
      caveats: ["Test orders are excluded"],
    });

    expect(context).toMatchObject({
      kind: "hypequery-business-context",
      version: 1,
      summary: "Grocery delivery",
      glossary: [{ term: "active customer", meaning: "Ordered in 30 days" }],
    });
    expect(protocolContextToBusinessProfile(context)).not.toHaveProperty("kind");
    expect(protocolContextToBusinessProfile(context)).toMatchObject({
      summary: "Grocery delivery",
      glossary: [{ term: "active customer", meaning: "Ordered in 30 days" }],
    });
  });

  it("round-trips a trimmed profile, so a new draft starts from exactly what was published", () => {
    const profile = {
      summary: "Grocery delivery",
      goals: ["Reduce churn"],
      kpis: [{ name: "GMV", definition: "Gross merchandise value" }],
      glossary: [{ term: "active customer", meaning: "Ordered in 30 days" }],
      caveats: ["Test orders are excluded"],
    };
    expect(protocolContextToBusinessProfile(businessProfileToProtocolContext(profile))).toEqual(
      profile,
    );
    expect(protocolContextToBusinessProfile(undefined)).toEqual({});
  });

  it("does not create a second identity for an empty profile", () => {
    expect(businessProfileToProtocolContext({})).toBeUndefined();
    expect(businessProfileToProtocolContext({ summary: "", goals: [] })).toBeUndefined();
  });

  it("rejects duplicate glossary definitions", () => {
    expect(() =>
      businessProfileToProtocolContext({
        glossary: [
          { term: "Active customer", meaning: "30 days" },
          { term: "active customer", meaning: "90 days" },
        ],
      }),
    ).toThrow("HQ_BUSINESS_CONTEXT_DUPLICATE");
  });
});
