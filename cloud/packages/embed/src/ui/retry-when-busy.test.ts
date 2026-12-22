import { describe, expect, it, vi } from "vitest";
import { embedRequestError } from "../protocol";
import { busyRetryAfterMs, MAX_BUSY_WAIT_MS, retryWhenBusy } from "./retry-when-busy";

const busy = (retryAfterSeconds?: number) =>
  Object.assign(new Error("Too many gateway requests. Try again shortly."), {
    busy: true,
    ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
  });
const rate = () => Object.assign(new Error("Too many queries for this user."), { status: 429 });
const noWait = () => Promise.resolve();

describe("retrying a busy refusal", () => {
  it("asks again after a busy 429, honouring Retry-After, and returns the rows", async () => {
    const run = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(busy(2))
      .mockRejectedValueOnce(busy())
      .mockResolvedValueOnce("rows");
    const waits: number[] = [];
    const wait = vi.fn(async (ms: number) => {
      waits.push(ms);
    });
    expect(await retryWhenBusy(run, new AbortController().signal, { wait })).toBe("rows");
    expect(run).toHaveBeenCalledTimes(3);
    // 2 s, then the 1 s default, each with under 250 ms of jitter.
    expect(waits[0]).toBeGreaterThanOrEqual(2_000);
    expect(waits[0]).toBeLessThanOrEqual(2_250);
    expect(waits[1]).toBeGreaterThanOrEqual(1_000);
    expect(waits[1]).toBeLessThanOrEqual(1_250);
  });

  it("shows a rate or quota refusal at once", async () => {
    const run = vi.fn<() => Promise<string>>().mockRejectedValue(rate());
    const wait = vi.fn(noWait);
    await expect(retryWhenBusy(run, new AbortController().signal, { wait })).rejects.toThrow(
      "Too many queries for this user.",
    );
    expect(run).toHaveBeenCalledTimes(1);
    expect(wait).not.toHaveBeenCalled();
  });

  it("gives up after its retries and shows the last refusal", async () => {
    const run = vi.fn<() => Promise<string>>().mockRejectedValue(busy());
    await expect(
      retryWhenBusy(run, new AbortController().signal, { retries: 2, wait: noWait }),
    ).rejects.toMatchObject({ busy: true });
    expect(run).toHaveBeenCalledTimes(3);
  });

  it("stops waiting as soon as it is aborted", async () => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      const run = vi.fn<() => Promise<string>>().mockRejectedValue(busy(5));
      const retried = retryWhenBusy(run, controller.signal);
      const settled = expect(retried).rejects.toMatchObject({ name: "AbortError" });
      await vi.advanceTimersByTimeAsync(100);
      controller.abort();
      await settled;
      expect(run).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("caps a long Retry-After", () => {
    expect(busyRetryAfterMs(busy(60))).toBe(MAX_BUSY_WAIT_MS);
    expect(busyRetryAfterMs(rate())).toBeNull();
    expect(busyRetryAfterMs(null)).toBeNull();
  });

  it("reads the embed API's busy refusal, and not its other 429s", () => {
    const refused = (body: unknown) =>
      embedRequestError(
        { status: 429, headers: new Headers({ "retry-after": "3" }) },
        body,
        "The request failed.",
      );
    const busyRefusal = refused({
      error: { code: "HQ_CLOUD_GATEWAY_RATE_LIMITED", message: "Busy.", busy: true },
    });
    expect(busyRefusal).toMatchObject({ busy: true, retryAfterSeconds: 3 });
    expect(busyRetryAfterMs(busyRefusal)).toBe(3_000);
    const rateRefusal = refused({
      error: { code: "HQ_CLOUD_GATEWAY_RATE_LIMITED", message: "Too many." },
    });
    expect(rateRefusal.busy).toBe(false);
    expect(busyRetryAfterMs(rateRefusal)).toBeNull();
  });
});
