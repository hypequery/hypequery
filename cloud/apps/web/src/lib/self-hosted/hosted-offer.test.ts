import { describe, expect, it } from "vitest";

import { HOSTED_OFFER_URL, hostedOfferUrl } from "./hosted-offer";

describe("the hosted offer", () => {
  it("is shown on a self-hosted instance and never on our hosted deployment", () => {
    expect(hostedOfferUrl({})).toBe(HOSTED_OFFER_URL);
    expect(hostedOfferUrl({ HYPEQUERY_CLOUD_REGION: "eu" })).toBeNull();
  });
});
