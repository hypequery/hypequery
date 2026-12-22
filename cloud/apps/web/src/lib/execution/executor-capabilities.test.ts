import { describe, expect, it, vi } from "vitest";
import { createExecutorCapabilities } from "./executor-capabilities";

const TOKEN = "executor-token-that-is-long-enough-to-pass";
const environment = {
  HYPEQUERY_EXECUTOR_URL: "https://executor.internal/base",
  HYPEQUERY_EXECUTOR_TOKEN: TOKEN,
};

function record(features: unknown[]) {
  return Response.json({ kind: "hypequery-cloud-executor-capabilities", version: 1, features });
}

function setup(answers: Array<() => Promise<Response> | Response>) {
  let clock = 0;
  const fetch = vi.fn(async () => {
    const next = answers.shift();
    if (!next) throw new Error("unexpected fetch");
    return next();
  });
  const warn = vi.fn();
  const capabilities = createExecutorCapabilities({
    environment,
    fetch: fetch as unknown as typeof globalThis.fetch,
    now: () => clock,
    warn,
    ttlMs: 1000,
  });
  return {
    capabilities,
    fetch,
    warn,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe("executor capabilities", () => {
  it("reads the features from a valid record, with the service token", async () => {
    const { capabilities, fetch, warn } = setup([() => record(["relationship-measures"])]);
    await expect(capabilities.supports("relationship-measures")).resolves.toBe(true);
    const [url, init] = fetch.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.href).toBe("https://executor.internal/base/v1/capabilities");
    expect(init).toMatchObject({
      method: "GET",
      headers: { authorization: `Bearer ${TOKEN}` },
      redirect: "error",
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it("hides a feature a valid record leaves out, and warns once per refresh", async () => {
    const { capabilities, fetch, warn, advance } = setup([
      () => record(["something-newer"]),
      () => record([]),
    ]);
    await expect(capabilities.supports("relationship-measures")).resolves.toBe(false);
    await expect(capabilities.supports("relationship-measures")).resolves.toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        code: "HQ_CLOUD_EXECUTOR_FEATURES_MISSING",
        missing: ["relationship-measures"],
      }),
    );
    advance(1000);
    await capabilities.supports("relationship-measures");
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("treats a 404 as an executor that predates the endpoint", async () => {
    const { capabilities } = setup([() => new Response("not found", { status: 404 })]);
    await expect(capabilities.features()).resolves.toEqual(new Set());
  });

  it("keeps the full set on an error when nothing is known yet", async () => {
    const { capabilities, advance } = setup([
      () => new Response("unavailable", { status: 503 }),
      () => Promise.reject(new TypeError("fetch failed")),
      () => Response.json({ not: "a record" }),
    ]);
    await expect(capabilities.supports("relationship-measures")).resolves.toBe(true);
    advance(1000);
    await expect(capabilities.supports("relationship-measures")).resolves.toBe(true);
    advance(1000);
    await expect(capabilities.supports("relationship-measures")).resolves.toBe(true);
  });

  it("keeps the last known answer on an error", async () => {
    const { capabilities, advance } = setup([
      () => new Response("not found", { status: 404 }),
      () => Promise.reject(new DOMException("timed out", "TimeoutError")),
    ]);
    await expect(capabilities.supports("relationship-measures")).resolves.toBe(false);
    advance(1000);
    await expect(capabilities.supports("relationship-measures")).resolves.toBe(false);
  });

  it("shares one request between concurrent callers", async () => {
    let release!: (response: Response) => void;
    const { capabilities, fetch } = setup([
      () => new Promise<Response>((resolve) => (release = resolve)),
    ]);
    const answers = Promise.all([
      capabilities.supports("relationship-measures"),
      capabilities.supports("relationship-measures"),
    ]);
    await Promise.resolve();
    release(record(["relationship-measures"]));
    await expect(answers).resolves.toEqual([true, true]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("offers every feature when no executor is configured", async () => {
    const fetch = vi.fn();
    const capabilities = createExecutorCapabilities({
      environment: {},
      fetch: fetch as unknown as typeof globalThis.fetch,
    });
    await expect(capabilities.supports("relationship-measures")).resolves.toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  });
});
