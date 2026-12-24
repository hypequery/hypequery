import { afterEach, describe, expect, it, vi } from "vitest";
import { productionAnswers } from "./answer-source";

afterEach(() => vi.restoreAllMocks());

describe("Production answer cards", () => {
  it("run their query as the member through the answers route", async () => {
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        Response.json(
          { rows: [{ revenue: 7 }] },
          { headers: { "x-hypequery-request-id": "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f" } },
        ),
      );
    const answered = await productionAnswers.runQuery(
      "orders",
      { measures: ["revenue"] },
      new AbortController().signal,
    );
    // The card shows the request its own rows came from.
    expect(answered).toEqual({
      rows: [{ revenue: 7 }],
      requestId: "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f",
    });
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("/api/assistant/answers");
    expect(JSON.parse(init!.body as string)).toEqual({
      dataset: "orders",
      query: { measures: ["revenue"] },
    });
  });

  it("explain a refusal", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json(
        { error: "Your role cannot read orders." },
        { status: 403, headers: { "x-hypequery-request-id": "refused-request" } },
      ),
    );
    await expect(
      productionAnswers.runQuery("orders", {}, new AbortController().signal),
    ).rejects.toMatchObject({
      message: "Your role cannot read orders.",
      requestId: "refused-request",
    });
  });
});
