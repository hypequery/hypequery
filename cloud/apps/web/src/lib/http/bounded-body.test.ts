import { describe, expect, it } from "vitest";
import { z } from "zod";
import { readBoundedBody, readJson, readJsonBody, RequestBodyTooLargeError } from "./bounded-body";

function chunked(parts: string[]) {
  const encoder = new TextEncoder();
  return new Request("https://example.test", {
    method: "POST",
    body: new ReadableStream({
      start(controller) {
        for (const part of parts) controller.enqueue(encoder.encode(part));
        controller.close();
      },
    }),
    duplex: "half",
  } as RequestInit);
}

describe("bounded request bodies", () => {
  it("reads a body within the limit", async () => {
    await expect(readBoundedBody(chunked(['{"a":', "1}"]), 16)).resolves.toBe('{"a":1}');
  });

  it("refuses a declared length over the limit without reading", async () => {
    const request = new Request("https://example.test", {
      method: "POST",
      headers: { "content-length": "17" },
      body: "x",
    });
    await expect(readBoundedBody(request, 16)).rejects.toBeInstanceOf(RequestBodyTooLargeError);
  });

  it("cuts off a chunked body with no length once it passes the limit", async () => {
    await expect(
      readBoundedBody(chunked(["x".repeat(10), "x".repeat(10)]), 16),
    ).rejects.toBeInstanceOf(RequestBodyTooLargeError);
  });
});

describe("JSON bodies read without a schema", () => {
  it("answers null when the body is too large, not UTF-8 or not JSON", async () => {
    await expect(readJson(chunked(['{"a":', "1}"]), 16)).resolves.toEqual({ a: 1 });
    await expect(readJson(chunked(['{"a":', "1}"]), 4)).resolves.toBeNull();
    await expect(readJson(chunked(["{"]), 16)).resolves.toBeNull();
    const latin1 = new Request("https://example.test", {
      method: "POST",
      body: new Uint8Array([0x22, 0xe9, 0x22]),
    });
    await expect(readJson(latin1)).resolves.toBeNull();
  });
});

describe("bounded JSON bodies", () => {
  const schema = z.object({ a: z.number(), b: z.string().default("x") }).strict();
  const post = (body: string) => new Request("https://example.test", { method: "POST", body });

  it("parses a body the schema accepts", async () => {
    await expect(readJsonBody(post('{"a":1}'), schema, 64)).resolves.toEqual({
      ok: true,
      data: { a: 1, b: "x" },
    });
  });

  it("names why a body was refused", async () => {
    await expect(readJsonBody(post(`{"a":"${"x".repeat(80)}"}`), schema, 64)).resolves.toEqual({
      ok: false,
      reason: "too-large",
      issues: [],
    });
    await expect(readJsonBody(post("{a:1"), schema, 64)).resolves.toMatchObject({
      ok: false,
      reason: "not-json",
    });
    await expect(readJsonBody(post('{"a":"1","c":2}'), schema, 64)).resolves.toEqual({
      ok: false,
      reason: "invalid",
      issues: [
        { path: "a", message: expect.any(String) },
        { path: "", message: expect.any(String) },
      ],
    });
  });
});
