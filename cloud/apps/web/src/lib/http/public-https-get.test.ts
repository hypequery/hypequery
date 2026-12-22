import { describe, expect, it, vi } from "vitest";

const lookup = vi.hoisted(() => vi.fn());
vi.mock("node:dns/promises", () => ({ lookup }));

import { PublicFetchError, publicHttpsGet } from "./public-https-get";

const options = { maxBytes: 1024, timeoutMs: 1_000 };

describe("public https GET", () => {
  it("gives up when name resolution outlasts the deadline", async () => {
    lookup.mockImplementationOnce(() => new Promise(() => undefined));
    await expect(
      publicHttpsGet("https://slow.example.com/jwks.json", { maxBytes: 1024, timeoutMs: 20 }),
    ).rejects.toThrow("could not be resolved");
  });

  it.each([
    ["plain http", "http://example.com/jwks.json"],
    ["credentials in the URL", "https://user:pass@example.com/jwks.json"],
    ["something that isn't a URL", "not a url"],
    ["a non-standard port", "https://example.com:8443/jwks.json"],
  ])("refuses %s before resolving anything", async (_, url) => {
    await expect(publicHttpsGet(url, options)).rejects.toBeInstanceOf(PublicFetchError);
    expect(lookup).not.toHaveBeenCalled();
  });

  it.each([
    ["loopback", [{ address: "127.0.0.1", family: 4 }]],
    ["cloud metadata", [{ address: "169.254.169.254", family: 4 }]],
    ["a private network", [{ address: "10.0.0.5", family: 4 }]],
    ["IPv6 loopback", [{ address: "::1", family: 6 }]],
    // One public and one private answer could be rebound to the private one.
    [
      "a mix of public and private",
      [
        { address: "93.184.216.34", family: 4 },
        { address: "10.0.0.5", family: 4 },
      ],
    ],
  ])("refuses a host resolving to %s", async (_, addresses) => {
    lookup.mockResolvedValueOnce(addresses);
    await expect(publicHttpsGet("https://idp.example.com/jwks.json", options)).rejects.toThrow(
      "The host must resolve only to public addresses.",
    );
  });
});
