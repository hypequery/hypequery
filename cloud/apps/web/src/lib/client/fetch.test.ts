import { afterEach, describe, expect, it, vi } from "vitest";
import { requestJson } from "./fetch";

afterEach(() => vi.unstubAllGlobals());

function stub(response: () => Response) {
  const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () =>
    response(),
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

describe("requestJson", () => {
  it("sends a body as JSON, uncached, and resolves the response's JSON", async () => {
    const fetch = stub(() => Response.json({ ok: 1 }));
    await expect(requestJson("/x", { method: "PUT", body: "{}" })).resolves.toEqual({ ok: 1 });
    const init = fetch.mock.calls[0]![1]!;
    expect(init.cache).toBe("no-store");
    expect(new Headers(init.headers).get("content-type")).toBe("application/json");
  });

  it("names no content type for a request without a body", async () => {
    const fetch = stub(() => Response.json({}));
    await requestJson("/x", { method: "DELETE" });
    expect(new Headers(fetch.mock.calls[0]![1]!.headers).has("content-type")).toBe(false);
  });

  it("fails with the body's error, else the fallback, else the status", async () => {
    stub(() => Response.json({ error: "Connection not found." }, { status: 404 }));
    await expect(requestJson("/x")).rejects.toThrow("Connection not found.");
    stub(() => new Response("<html>", { status: 502 }));
    await expect(
      requestJson("/x", undefined, { fallback: "Something went wrong." }),
    ).rejects.toThrow("Something went wrong.");
    await expect(requestJson("/x")).rejects.toThrow("Request failed (502).");
  });

  it("treats a success without a JSON body as a failure", async () => {
    stub(() => new Response(null, { status: 204 }));
    await expect(requestJson("/x")).rejects.toThrow("Request failed (204).");
  });

  it("reads a /v1 error's message, and keeps the status", async () => {
    stub(() =>
      Response.json({ error: { code: "taken", message: "Slug taken." } }, { status: 409 }),
    );
    await expect(requestJson("/v1/org")).rejects.toMatchObject({
      name: "RequestError",
      message: "Slug taken.",
      status: 409,
      body: { error: { code: "taken", message: "Slug taken." } },
    });
  });

  it("says so in words when there is no connection", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    await expect(requestJson("/x")).rejects.toMatchObject({
      message: expect.stringContaining("Couldn't reach hypequery"),
      status: 0,
    });
  });

  it("passes a cancelled request's own reason on", async () => {
    const cancelled = new DOMException("Aborted", "AbortError");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(cancelled));
    await expect(requestJson("/x", { signal: AbortSignal.abort() })).rejects.toBe(cancelled);
  });
});
