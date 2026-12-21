import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createAdmissionController,
  type AdmissionLimits,
  type AdmissionResult,
} from "./admission.js";

const LIMITS: AdmissionLimits = {
  maxConcurrent: 4,
  maxConcurrentPerOrganization: 2,
  maxConcurrentPerProject: 2,
  maxQueued: 4,
  maxQueuedPerOrganization: 2,
  maxQueueWaitMs: 1_000,
};

const acme = { organizationId: "org-acme", projectId: "env-acme-prod" };
const acmeStaging = { organizationId: "org-acme", projectId: "env-acme-staging" };
const globex = { organizationId: "org-globex", projectId: "env-globex-prod" };
const initech = { organizationId: "org-initech", projectId: "env-initech-prod" };

function admitted(result: AdmissionResult) {
  if (!result.admitted) throw new Error(`expected admission, got ${result.reason}`);
  return result;
}

/** Resolves on the next microtask turn only if `promise` already has. */
async function settledNow<T>(promise: Promise<T>): Promise<T | "pending"> {
  return Promise.race([promise, Promise.resolve().then(() => "pending" as const)]);
}

describe("admission controller", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("admits immediately while every cap has room", async () => {
    const admission = createAdmissionController(LIMITS);

    const lease = admitted(await admission.acquire(acme));

    expect(lease.waitedMs).toBe(0);
    expect(admission.snapshot()).toEqual({ inFlight: 1, queued: 0 });
    lease.release();
    expect(admission.snapshot()).toEqual({ inFlight: 0, queued: 0 });
  });

  it("holds a request over the cap, then refuses it closed once the wait expires", async () => {
    const admission = createAdmissionController(LIMITS);
    admitted(await admission.acquire(acme));
    admitted(await admission.acquire(acme));

    const waiting = admission.acquire(acme);
    expect(await settledNow(waiting)).toBe("pending");
    expect(admission.snapshot().queued).toBe(1);

    await vi.advanceTimersByTimeAsync(LIMITS.maxQueueWaitMs);

    await expect(waiting).resolves.toEqual({
      admitted: false,
      reason: "queue-timeout",
      waitedMs: LIMITS.maxQueueWaitMs,
    });
    expect(admission.snapshot()).toEqual({ inFlight: 2, queued: 0 });
  });

  it("admits a waiter as soon as a slot is released", async () => {
    const admission = createAdmissionController(LIMITS);
    const first = admitted(await admission.acquire(acme));
    admitted(await admission.acquire(acme));

    const waiting = admission.acquire(acme);
    await vi.advanceTimersByTimeAsync(250);
    first.release();

    const lease = admitted(await waiting);
    expect(lease.waitedMs).toBe(250);
    expect(admission.snapshot()).toEqual({ inFlight: 2, queued: 0 });
  });

  it("does not let one organisation at its cap block another", async () => {
    const admission = createAdmissionController(LIMITS);
    admitted(await admission.acquire(acme));
    admitted(await admission.acquire(acmeStaging));
    const acmeWaiting = admission.acquire(acme);

    // Acme is at its organisation cap and queued; Globex still has room.
    const globexLease = admitted(await admission.acquire(globex));

    expect(globexLease.waitedMs).toBe(0);
    expect(await settledNow(acmeWaiting)).toBe("pending");
  });

  it("admits a later waiter that fits rather than stalling behind one that does not", async () => {
    const admission = createAdmissionController({ ...LIMITS, maxConcurrent: 3 });
    const acmeFirst = admitted(await admission.acquire(acme));
    admitted(await admission.acquire(acmeStaging));
    const globexFirst = admitted(await admission.acquire(globex));

    // The instance is full. Acme would also exceed its organisation cap;
    // Initech is blocked only by the instance.
    const acmeWaiting = admission.acquire(acme);
    const initechWaiting = admission.acquire(initech);

    globexFirst.release();

    admitted(await initechWaiting);
    expect(await settledNow(acmeWaiting)).toBe("pending");
    acmeFirst.release();
    admitted(await acmeWaiting);
  });

  it("refuses at once when the queue is full rather than waiting", async () => {
    const admission = createAdmissionController({ ...LIMITS, maxConcurrent: 1, maxQueued: 1 });
    admitted(await admission.acquire(acme));
    void admission.acquire(globex);

    await expect(admission.acquire(initech)).resolves.toEqual({
      admitted: false,
      reason: "queue-full",
      waitedMs: 0,
    });
  });

  it("stops one organisation filling the queue for everyone", async () => {
    const admission = createAdmissionController(LIMITS);
    admitted(await admission.acquire(acme));
    admitted(await admission.acquire(acmeStaging));
    void admission.acquire(acme);
    void admission.acquire(acme);

    await expect(admission.acquire(acme)).resolves.toMatchObject({
      admitted: false,
      reason: "queue-full",
    });
    // The queue still has room for someone else.
    admitted(await admission.acquire(globex));
  });

  it("refuses immediately when waiting is disabled", async () => {
    const admission = createAdmissionController({ ...LIMITS, maxConcurrent: 1, maxQueued: 0 });
    admitted(await admission.acquire(acme));

    await expect(admission.acquire(globex)).resolves.toMatchObject({
      admitted: false,
      reason: "queue-full",
    });
  });

  it("frees a slot the moment its request is cancelled", async () => {
    const admission = createAdmissionController({ ...LIMITS, maxConcurrent: 1 });
    const controller = new AbortController();
    admitted(await admission.acquire(acme, controller.signal));
    const waiting = admission.acquire(globex);

    controller.abort();

    admitted(await waiting);
    expect(admission.snapshot()).toEqual({ inFlight: 1, queued: 0 });
  });

  it("removes a cancelled waiter without admitting it", async () => {
    const admission = createAdmissionController({ ...LIMITS, maxConcurrent: 1 });
    const holder = admitted(await admission.acquire(acme));
    const controller = new AbortController();
    const waiting = admission.acquire(globex, controller.signal);

    controller.abort();

    await expect(waiting).resolves.toMatchObject({ admitted: false, reason: "cancelled" });
    holder.release();
    expect(admission.snapshot()).toEqual({ inFlight: 0, queued: 0 });
  });

  it("refuses an already-cancelled request without taking a slot", async () => {
    const admission = createAdmissionController(LIMITS);
    const controller = new AbortController();
    controller.abort();

    await expect(admission.acquire(acme, controller.signal)).resolves.toMatchObject({
      admitted: false,
      reason: "cancelled",
    });
    expect(admission.snapshot().inFlight).toBe(0);
  });

  it("releases a lease once however many times release and abort both fire", async () => {
    const admission = createAdmissionController(LIMITS);
    const controller = new AbortController();
    const first = admitted(await admission.acquire(acme, controller.signal));
    admitted(await admission.acquire(globex));

    first.release();
    controller.abort();
    first.release();

    expect(admission.snapshot().inFlight).toBe(1);
  });

  it("rejects limits that would make admission meaningless", () => {
    expect(() => createAdmissionController({ ...LIMITS, maxConcurrent: 0 })).toThrow(
      /maxConcurrent/,
    );
    expect(() => createAdmissionController({ ...LIMITS, maxQueueWaitMs: -1 })).toThrow(
      /maxQueueWaitMs/,
    );
  });
});
