import { describe, expect, it, vi } from "vitest";

import { mayIssueCertificate } from "./certificate-ask";

const environment = { HYPEQUERY_CUSTOMER_DOMAIN: "customers.example.net" };

function exists(...slugs: string[]) {
  return vi.fn(async (slug: string) => slugs.includes(slug));
}

describe("certificates for project hostnames", () => {
  it("allows a hostname whose project exists", async () => {
    const projectExists = exists("acme");
    await expect(
      mayIssueCertificate("acme.customers.example.net", { environment, projectExists }),
    ).resolves.toBe(true);
    expect(projectExists).toHaveBeenCalledWith("acme");
  });

  it("refuses a project that doesn't exist", async () => {
    await expect(
      mayIssueCertificate("nobody.customers.example.net", {
        environment,
        projectExists: exists("acme"),
      }),
    ).resolves.toBe(false);
  });

  it.each([
    null,
    "",
    "customers.example.net",
    "a.b.customers.example.net",
    "acme.example.org",
    "acme.customers.example.net.evil.test",
  ])("refuses %s without looking anything up", async (hostname) => {
    const projectExists = exists("acme", "a", "b");
    await expect(mayIssueCertificate(hostname, { environment, projectExists })).resolves.toBe(
      false,
    );
    expect(projectExists).not.toHaveBeenCalled();
  });

  it("matches a customer domain served on its own port", async () => {
    await expect(
      mayIssueCertificate("acme.customers.example.net", {
        environment: { HYPEQUERY_CUSTOMER_DOMAIN: "customers.example.net:8443" },
        projectExists: exists("acme"),
      }),
    ).resolves.toBe(true);
  });

  it("is never answered by our hosted deployment", async () => {
    const projectExists = exists("acme");
    await expect(
      mayIssueCertificate("acme.hypequery.app", {
        environment: { HYPEQUERY_CLOUD_REGION: "eu" },
        projectExists,
      }),
    ).resolves.toBe(false);
    expect(projectExists).not.toHaveBeenCalled();
  });
});
