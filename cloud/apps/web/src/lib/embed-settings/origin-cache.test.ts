import { describe, expect, it, vi } from "vitest";
import { ALLOWED_ORIGINS_TTL_MS, createAllowedOriginsCache } from "./origin-cache";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("allowed origins cache", () => {
  it("reads once per slug per lifetime, and again after it or a clear", async () => {
    let time = 0;
    const read = vi.fn(async (slug: string) => (slug === "known" ? ["https://a.com"] : null));
    const cache = createAllowedOriginsCache(read, () => time);
    await cache.get("known");
    await cache.get("known");
    expect(await cache.get("unknown")).toBeNull();
    await flush();
    await cache.get("unknown");
    expect(read).toHaveBeenCalledTimes(2);
    time = ALLOWED_ORIGINS_TTL_MS;
    await cache.get("known");
    cache.clear();
    await cache.get("known");
    expect(read).toHaveBeenCalledTimes(4);
  });

  it("doesn't keep a failed read", async () => {
    const read = vi
      .fn<(slug: string) => Promise<readonly string[] | null>>()
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValueOnce(["https://a.com"]);
    const cache = createAllowedOriginsCache(read);
    await expect(cache.get("known")).rejects.toThrow("down");
    await flush();
    expect(await cache.get("known")).toEqual(["https://a.com"]);
  });

  it("doesn't let a failed read drop a newer entry", async () => {
    let fail!: (error: Error) => void;
    const read = vi
      .fn<(slug: string) => Promise<readonly string[] | null>>()
      .mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)))
      .mockResolvedValue(["https://a.com"]);
    const cache = createAllowedOriginsCache(read);
    const first = cache.get("known");
    cache.clear();
    await cache.get("known");
    fail(new Error("down"));
    await expect(first).rejects.toThrow();
    await flush();
    await cache.get("known");
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("keeps endpoints in use while random slugs come and go", async () => {
    const read = vi.fn(async (slug: string) => (slug === "live" ? ["https://a.com"] : null));
    const cache = createAllowedOriginsCache(read);
    await cache.get("live");
    await flush();
    for (let index = 0; index < 5_000; index++) await cache.get(`random-${index}`);
    await flush();
    await cache.get("live");
    expect(read.mock.calls.filter(([slug]) => slug === "live")).toHaveLength(1);
  });
});
