import { afterEach, expect, it, vi } from "vitest";
import { draftErrorMessage, draftFetch, draftJson, draftHeaders, errorOf } from "./fetch";

afterEach(() => vi.unstubAllGlobals());

it("names the draft only when there is one, and the JSON type only when asked", () => {
  expect(draftHeaders("draft-a")).toEqual({ "x-hypequery-draft-id": "draft-a" });
  expect(draftHeaders(null)).toEqual({});
  expect(draftHeaders(undefined, true)).toEqual({ "content-type": "application/json" });
  expect(draftHeaders("draft-a", true)).toEqual({
    "content-type": "application/json",
    "x-hypequery-draft-id": "draft-a",
  });
});

it("sends a JSON body with its type, and keeps the rest of the request", async () => {
  const fetch = vi.fn(async () => Response.json({}));
  vi.stubGlobal("fetch", fetch);
  const signal = new AbortController().signal;
  await draftFetch("draft-a", "/api/semantic-draft", { method: "PATCH", json: { a: 1 }, signal });
  await draftFetch(null, "/api/semantic-draft", { cache: "no-store", headers: { x: "y" } });
  expect(fetch.mock.calls).toEqual([
    [
      "/api/semantic-draft",
      {
        method: "PATCH",
        signal,
        headers: { "content-type": "application/json", "x-hypequery-draft-id": "draft-a" },
        body: JSON.stringify({ a: 1 }),
      },
    ],
    ["/api/semantic-draft", { cache: "no-store", headers: { x: "y" } }],
  ]);
});

it("reports failed gate issues rather than a generic publication error", async () => {
  const response = Response.json(
    {
      gates: [
        { gate: "protocol", ok: true, issues: [] },
        {
          gate: "copy",
          ok: false,
          issues: [{ path: "$", message: "Revenue needs a description." }],
        },
        {
          gate: "execution",
          ok: false,
          issues: [{ path: "$", message: "Could not reach ClickHouse." }],
        },
      ],
    },
    { status: 422 },
  );
  expect(await errorOf(response, "Failed")).toBe(
    "Revenue needs a description.\nCould not reach ClickHouse. Check the connection in Settings and try again.",
  );
});
it("keeps toasts bounded and deduplicates repeated check messages", async () => {
  const issues = ["First", "First", "Second", "Third", "Fourth"].map((message) => ({
    path: "$",
    message,
  }));
  expect(
    await errorOf(Response.json({ gates: [{ gate: "copy", ok: false, issues }] }), "Failed"),
  ).toBe("First\nSecond\nThird (+1 more)");
});
it("preserves explicit errors and fallback for an empty gate list", async () => {
  expect(await errorOf(Response.json({ error: "Draft changed", gates: [] }), "Failed")).toBe(
    "Draft changed",
  );
  expect(await errorOf(Response.json({ gates: [] }), "Failed")).toBe("Failed");
});

it("names the affected dataset and measure while hiding blocked follow-on checks", async () => {
  const response = Response.json(
    {
      error: "Validation failed",
      gates: [
        {
          gate: "schema",
          ok: false,
          issues: [
            { path: "$.datasets[0].measures[0].field", message: "sum needs a numeric column." },
          ],
        },
        {
          gate: "execution",
          ok: false,
          issues: [{ path: "$", message: "Fix the earlier checks first." }],
        },
      ],
    },
    { status: 422 },
  );
  expect(
    await errorOf(response, "Failed", {
      datasets: [{ name: "orders", measures: [{ name: "revenue" }] }],
    }),
  ).toBe("orders › revenue › field: sum needs a numeric column.");
});
it("preserves field validation issues returned outside gate results", async () => {
  expect(
    await errorOf(
      Response.json(
        {
          error: "Invalid model",
          issues: [{ path: "$", message: "Measure name is already in use." }],
        },
        { status: 422 },
      ),
      "Failed",
    ),
  ).toBe("Measure name is already in use.");
});
it.each([
  [401, "Your session has expired. Sign in again to continue."],
  [403, "You don’t have permission to do this. Ask an organization admin for access."],
  [404, "This draft or project is no longer available. Return to Datasets and select it again."],
  [
    409,
    "The draft or production changed. Refresh to review the latest changes before trying again.",
  ],
  [429, "Too many requests. Wait a moment, then try again."],
  [502, "Could not save. The service is temporarily unavailable. Try again shortly."],
  [500, "Could not save. Try again. If it keeps failing, contact support."],
])("explains HTTP %i failures even when the server returns HTML", async (status, message) => {
  expect(
    await errorOf(
      new Response("<html>upstream error</html>", { status: Number(status) }),
      "Could not save.",
    ),
  ).toBe(message);
});
it("handles malformed error payloads without hiding a useful fallback", async () => {
  expect(await errorOf(Response.json({ gates: [null], issues: [null] }), "Could not save.")).toBe(
    "Could not save.",
  );
});
it("turns browser transport failures into recovery instructions and preserves domain errors", () => {
  expect(draftErrorMessage(new TypeError("Failed to fetch"), "Failed")).toBe(
    "Could not connect. Check your internet connection and try again.",
  );
  const timeout = new Error("timed out");
  timeout.name = "TimeoutError";
  expect(draftErrorMessage(timeout, "Failed")).toBe("The request timed out. Try again.");
  expect(draftErrorMessage(new Error("Draft changed. Refresh it."), "Failed")).toBe(
    "Draft changed. Refresh it.",
  );
});

it("explains guarded update validation using the returned merged model", async () => {
  const response = Response.json(
    {
      error: "Resolve every conflict and validation error before applying.",
      update: {
        contract: { datasets: [{ name: "orders" }] },
        gates: [
          {
            gate: "schema",
            ok: false,
            issues: [{ path: "$.datasets[0].source", message: "Unknown table." }],
          },
        ],
      },
    },
    { status: 422 },
  );
  expect(await errorOf(response, "Failed")).toBe("orders › source: Unknown table.");
});
it("leaves a server error that names the setting to change as it is", async () => {
  const error =
    "The AI assistant needs an Anthropic API key: set ANTHROPIC_API_KEY for the web service.";
  expect(await errorOf(Response.json({ error }, { status: 503 }), "Failed")).toBe(error);
});
it("adds recovery to a server error while preserving its explanation", async () => {
  expect(
    await errorOf(Response.json({ error: "Could not save the draft." }, { status: 500 }), "Failed"),
  ).toBe("Could not save the draft. Try again. If it keeps failing, contact support.");
});

it("answers with the JSON, or fails with the reason and the status", async () => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ revision: 2 }));
  vi.stubGlobal("fetch", fetch);
  const options = { draftId: "draft-a", json: { revision: 1 }, fallback: "Could not save." };
  await expect(draftJson("/api/x", options)).resolves.toEqual({ revision: 2 });
  expect(fetch.mock.calls[0]![1]).toMatchObject({ method: "POST", body: '{"revision":1}' });

  fetch.mockResolvedValueOnce(Response.json({ error: "Changed." }, { status: 409 }));
  await expect(draftJson("/api/x", options)).rejects.toMatchObject({
    name: "RequestError",
    message: "Changed.",
    status: 409,
  });
  fetch.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await expect(draftJson("/api/x", options)).rejects.toMatchObject({
    message: expect.stringContaining("Could not connect."),
    status: 0,
  });
  fetch.mockResolvedValueOnce(new Response("<html>"));
  await expect(draftJson("/api/x", options)).rejects.toMatchObject({
    message: expect.stringContaining("unexpected response"),
    status: 200,
  });
});

it("gives a caller that cancelled its request its own reason back", async () => {
  const controller = new AbortController();
  const reason = new DOMException("Left the page", "AbortError");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      controller.abort(reason);
      throw reason;
    }),
  );
  await expect(
    draftJson("/api/x", { signal: controller.signal, fallback: "Could not load." }),
  ).rejects.toBe(reason);
});
