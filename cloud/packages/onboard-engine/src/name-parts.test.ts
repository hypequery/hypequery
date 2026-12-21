import { describe, expect, it } from "vitest";
import { idLike, nameParts, sensitiveName } from "./name-parts";

describe("column name rules", () => {
  it("splits snake, kebab and camel case into parts", () => {
    expect(nameParts("apiKey")).toEqual(["api", "key"]);
    expect(nameParts("API_KEY")).toEqual(["api", "key"]);
    expect(nameParts("card-number")).toEqual(["card", "number"]);
  });
  it("flags personal data and credentials on whole name parts", () => {
    for (const name of [
      "email",
      "user_email",
      "phone_number",
      "password_hash",
      "api_key",
      "secretKey",
      "access_token",
      "card_number",
      "billing_address",
      "ip",
      "iban",
    ])
      expect(sensitiveName(name), name).toBe(true);
  });
  it("does not flag words that only contain those letters", () => {
    for (const name of [
      "sort_key",
      "keyword",
      "passenger_count",
      "scorecard",
      "bypass",
      "card_brand",
      "monkey",
      "event_name",
      "zip_code",
    ])
      expect(sensitiveName(name), name).toBe(false);
  });
  it("recognises id and key columns", () => {
    for (const name of ["id", "user_id", "orderUuid", "account_key", "tenant_guid"])
      expect(idLike(name), name).toBe(true);
    for (const name of ["amount", "identity_provider", "keyword"])
      expect(idLike(name), name).toBe(false);
  });
});
