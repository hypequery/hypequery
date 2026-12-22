import { describe, expect, it } from "vitest";
import {
  customerDomainLabel,
  customerDomainProblems,
  customerEndpointOrigin,
  endpointSlugFromHost,
  isCustomerDomainHost,
  parseCustomerDomain,
} from "./customer-host";

describe("customer hosts", () => {
  it("accepts one exact label under the customer domain", () => {
    expect(endpointSlugFromHost("Orders-123.HYPEQUERY.APP")).toBe("orders-123");
    expect(customerEndpointOrigin("orders-123")).toBe("https://orders-123.hypequery.app");
  });

  it("refuses lookalikes, nested names, ports and invalid labels", () => {
    for (const host of [
      "orders-123.hypequery.app.evil.test",
      "nested.orders-123.hypequery.app",
      "orders-123.hypequery.app:443",
      "orders-123.hypequery.app.",
      "-orders.hypequery.app",
      "hypequery.app",
    ]) {
      expect(endpointSlugFromHost(host)).toBeNull();
    }
  });
});

describe("a self-hosted instance's customer domain (decision 0034 §8)", () => {
  const own = { HYPEQUERY_CUSTOMER_DOMAIN: "Customers.Example.com" };
  const withPort = { HYPEQUERY_CUSTOMER_DOMAIN: "customers.example.com:8443" };
  const local = { HYPEQUERY_CUSTOMER_DOMAIN: "localhost:3000" };

  it("serves projects under the configured domain, and no longer under ours", () => {
    expect(customerEndpointOrigin("acme", own)).toBe("https://acme.customers.example.com");
    expect(endpointSlugFromHost("ACME.customers.example.com", own)).toBe("acme");
    expect(endpointSlugFromHost("acme.hypequery.app", own)).toBeNull();
    expect(isCustomerDomainHost("acme.customers.example.com", own)).toBe(true);
    expect(isCustomerDomainHost("customers.example.com", own)).toBe(true);
    expect(isCustomerDomainHost("a.b.customers.example.com:9", own)).toBe(true);
    expect(isCustomerDomainHost("app.example.com", own)).toBe(false);
    expect(isCustomerDomainHost("evilcustomers.example.com", own)).toBe(false);
    expect(customerDomainLabel(own)).toBe("customers.example.com");
  });

  it("matches the configured port exactly", () => {
    expect(customerEndpointOrigin("acme", withPort)).toBe(
      "https://acme.customers.example.com:8443",
    );
    expect(endpointSlugFromHost("acme.customers.example.com:8443", withPort)).toBe("acme");
    expect(endpointSlugFromHost("acme.customers.example.com", withPort)).toBeNull();
    expect(endpointSlugFromHost("acme.customers.example.com:9000", withPort)).toBeNull();
    expect(customerDomainLabel(withPort)).toBe("customers.example.com:8443");
    // The scheme's own port is no port.
    expect(
      customerEndpointOrigin("acme", { HYPEQUERY_CUSTOMER_DOMAIN: "customers.example.com:443" }),
    ).toBe("https://acme.customers.example.com");
  });

  it("serves a localhost domain over http, for one-machine runs", () => {
    expect(customerEndpointOrigin("acme", local)).toBe("http://acme.localhost:3000");
    expect(endpointSlugFromHost("acme.localhost:3000", local)).toBe("acme");
    expect(endpointSlugFromHost("localhost:3000", local)).toBeNull();
  });

  it("refuses lookalikes, nested names and invalid labels under it too", () => {
    for (const host of [
      "acme.customers.example.com.evil.test",
      "nested.acme.customers.example.com",
      "acme.customers.example.com.",
      "-acme.customers.example.com",
      "customers.example.com",
    ]) {
      expect(endpointSlugFromHost(host, own)).toBeNull();
    }
  });

  it("parses a domain with an optional port and nothing else", () => {
    expect(parseCustomerDomain("customers.example.com")).toEqual({
      hostname: "customers.example.com",
      port: null,
      protocol: "https:",
    });
    for (const value of [
      "https://customers.example.com",
      "customers.example.com/p",
      "customers.example.com:0",
      "customers.example.com:70000",
      "*.customers.example.com",
      "customers..example.com",
      "",
    ]) {
      expect(parseCustomerDomain(value)).toBeNull();
    }
  });

  describe("boot check", () => {
    const selfHosted = { appUrl: "https://app.example.com", hosted: false, production: true };

    it("requires the domain in a self-hosted production instance only", () => {
      expect(customerDomainProblems({}, selfHosted)).toEqual([
        expect.stringMatching(/^HYPEQUERY_CUSTOMER_DOMAIN is required/),
      ]);
      expect(customerDomainProblems({}, { ...selfHosted, production: false })).toEqual([]);
      expect(customerDomainProblems({}, { ...selfHosted, hosted: true })).toEqual([]);
      expect(customerDomainProblems(own, selfHosted)).toEqual([]);
    });

    it("refuses it on our hosted deployment", () => {
      expect(customerDomainProblems(own, { ...selfHosted, hosted: true })).toEqual([
        expect.stringMatching(/is for self-hosted instances/),
      ]);
    });

    it("keeps the app's host off the customer domain", () => {
      for (const domain of ["example.com", "app.example.com"]) {
        expect(customerDomainProblems({ HYPEQUERY_CUSTOMER_DOMAIN: domain }, selfHosted)).toEqual([
          expect.stringMatching(/must not contain the app's own host \(app\.example\.com\)/),
        ]);
      }
      expect(
        customerDomainProblems(
          { HYPEQUERY_CUSTOMER_DOMAIN: "customers.app.example.com" },
          selfHosted,
        ),
      ).toEqual([]);
    });

    it("allows a localhost domain in production only beside a localhost app", () => {
      expect(customerDomainProblems(local, selfHosted)).toEqual([
        "HYPEQUERY_CUSTOMER_DOMAIN must not be a localhost domain in production.",
      ]);
      // `localhost` itself is the app; projects are `{slug}.localhost`.
      expect(
        customerDomainProblems(
          { HYPEQUERY_CUSTOMER_DOMAIN: "customers.localhost:3000" },
          { ...selfHosted, appUrl: "http://localhost:3000" },
        ),
      ).toEqual([]);
      expect(
        customerDomainProblems(local, { ...selfHosted, appUrl: "http://localhost:3000" }),
      ).toEqual([expect.stringMatching(/must not contain the app's own host \(localhost\)/)]);
    });

    it("names a malformed value", () => {
      expect(
        customerDomainProblems({ HYPEQUERY_CUSTOMER_DOMAIN: "https://x.example.com" }, selfHosted),
      ).toEqual([expect.stringMatching(/must be a domain, with an optional port and no scheme/)]);
    });
  });
});
