import { expect, it } from "vitest";
import { readAnswer } from "./answer-request";

const answer = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  readAnswer(Response.json(body, { status, headers }), "Could not run this query.");
const failure = (reading: Promise<unknown>) => reading.catch((error: unknown) => error);

it("reads the rows and the request behind them", async () => {
  await expect(answer({ data: [1] }, 200, { "x-hypequery-request-id": "r1" })).resolves.toEqual({
    body: { data: [1] },
    requestId: "r1",
  });
  await expect(answer({ data: [] })).resolves.toEqual({ body: { data: [] } });
});

it("throws a refusal with what the server said about it", async () => {
  const refused = await failure(
    answer({ error: "Too many rows.", code: "LIMIT", retryable: false, requestId: "r2" }, 422),
  );
  expect(refused).toBeInstanceOf(Error);
  expect(refused).toMatchObject({
    message: "Too many rows.",
    code: "LIMIT",
    retryable: false,
    requestId: "r2",
  });
  expect(refused).not.toHaveProperty("busy");
});

it("marks only a full gateway as busy, with how long to wait", async () => {
  const busy = { error: "Busy.", busy: true };
  expect(await failure(answer(busy, 429, { "retry-after": "2" }))).toMatchObject({
    busy: true,
    retryAfterSeconds: 2,
  });
  expect(await failure(answer(busy, 429))).not.toHaveProperty("retryAfterSeconds");
  expect(await failure(answer({ error: "Quota." }, 429))).not.toHaveProperty("busy");
});
