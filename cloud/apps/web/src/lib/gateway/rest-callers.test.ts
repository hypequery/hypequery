import { beforeEach, describe, expect, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
vi.mock("@/db", () => ({ db: {} }));
vi.mock("@/auth", () => ({ auth: { api: { getSession } } }));

import { sessionCaller } from "./rest-callers";

const target = { project: "acme:analytics", environment: "production" } as const;

async function refusal(headers: Record<string, string>) {
  const response = await sessionCaller(
    new Request("https://acme.customers.example.net/api/analytics/datasets/orders/query", {
      method: "POST",
      headers,
    }),
    target,
  );
  if (!(response instanceof Response)) throw new Error("Expected a refusal.");
  const body = (await response.json()) as { error: { code: string } };
  return [response.status, body.error.code];
}

describe("a request with no usable key", () => {
  beforeEach(() => getSession.mockReset());

  it.each([
    ["no key at all", {}],
    ["a token that is no hypequery key", { authorization: "Bearer bad" }],
    [
      "such a token, from a browser",
      { authorization: "Bearer bad", origin: "https://app.example.com" },
    ],
  ])("asks for a key when it carries %s", async (_name, headers) => {
    expect(await refusal(headers)).toEqual([401, "HQ_CLOUD_GATEWAY_UNAUTHENTICATED"]);
    expect(getSession).not.toHaveBeenCalled();
  });

  it("refuses another site's page before reading the member's session", async () => {
    const requests: Record<string, string>[] = [
      { origin: "https://evil.example", cookie: "session=1" },
      { "sec-fetch-site": "cross-site", cookie: "session=1" },
    ];
    for (const headers of requests)
      expect(await refusal(headers)).toEqual([403, "HQ_CLOUD_GATEWAY_INVALID_ORIGIN"]);
    expect(getSession).not.toHaveBeenCalled();
  });
});
