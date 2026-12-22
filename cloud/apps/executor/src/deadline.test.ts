import { describe, expect, it, vi } from "vitest";
import { startDeadline, TIMED_OUT, within } from "./deadline.js";

describe("startDeadline", () => {
  it("counts down from the budget and stops at zero", () => {
    let at = 1_000;
    const deadline = startDeadline(500, () => at);
    expect(deadline.remainingMs()).toBe(500);
    at = 1_300;
    expect(deadline.remainingMs()).toBe(200);
    at = 2_000;
    expect(deadline.remainingMs()).toBe(0);
  });
});

describe("within", () => {
  it("passes on a result or error that lands in time", async () => {
    await expect(within(Promise.resolve(1), 50)).resolves.toBe(1);
    await expect(within(Promise.reject(new Error("no")), 50)).rejects.toThrow("no");
  });

  it("gives up at the deadline and hands a late result to onLate", async () => {
    let finish!: (value: string) => void;
    const work = new Promise<string>((resolve) => (finish = resolve));
    const onLate = vi.fn();
    await expect(within(work, 10, onLate)).resolves.toBe(TIMED_OUT);
    finish("late");
    await work;
    await Promise.resolve();
    expect(onLate).toHaveBeenCalledWith("late");
  });

  it("doesn't wait at all with no time left", async () => {
    const onLate = vi.fn();
    await expect(within(Promise.resolve(3), 0, onLate)).resolves.toBe(TIMED_OUT);
    await Promise.resolve();
    expect(onLate).toHaveBeenCalledWith(3);
  });
});
