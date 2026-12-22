import { describe, expect, it, vi } from "vitest";
import { acquireWithWait } from "./slot-wait";

describe("acquireWithWait", () => {
  const scope = { projectId: "env", identity: "id" };
  const busy = { allowed: false as const, retryAfterSeconds: 1, busy: true as const };
  const granted = { allowed: true as const, release: () => undefined };
  const noSleep = async () => undefined;

  it("waits for a concurrency slot instead of refusing a burst", async () => {
    const acquire = vi
      .fn()
      .mockResolvedValueOnce(busy)
      .mockResolvedValueOnce(busy)
      .mockResolvedValue(granted);
    const permit = await acquireWithWait({ acquire }, scope, { sleep: noSleep });
    expect(permit.allowed).toBe(true);
    expect(acquire).toHaveBeenCalledTimes(3);
  });

  it("refuses a rate or quota limit at once: only time resets it", async () => {
    const rate = { allowed: false as const, retryAfterSeconds: 40 };
    const acquire = vi.fn().mockResolvedValue(rate);
    expect(await acquireWithWait({ acquire }, scope, { sleep: noSleep })).toBe(rate);
    expect(acquire).toHaveBeenCalledOnce();
  });

  it("gives up after the longest wait, or when the caller goes away", async () => {
    const acquire = vi.fn().mockResolvedValue(busy);
    expect(
      (await acquireWithWait({ acquire }, scope, { maxWaitMs: 0, sleep: noSleep })).allowed,
    ).toBe(false);
    const controller = new AbortController();
    controller.abort();
    expect(
      (await acquireWithWait({ acquire }, scope, { signal: controller.signal, sleep: noSleep }))
        .allowed,
    ).toBe(false);
  });

  it("takes no slot for a caller that went away while waiting", async () => {
    const controller = new AbortController();
    const acquire = vi.fn().mockResolvedValueOnce(busy).mockResolvedValue(granted);
    const permit = await acquireWithWait({ acquire }, scope, {
      signal: controller.signal,
      sleep: async () => controller.abort(),
    });
    expect(permit.allowed).toBe(false);
    expect(acquire).toHaveBeenCalledOnce();
  });
});
