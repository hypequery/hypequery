import { describe, expect, it, vi } from "vitest";

import { createIngestWaker, ingestJobName } from "./wake-ingest";

const JOB = "projects/hypequery-prod/locations/europe-west3/jobs/hypequery-ingest";

describe("wakeIngest", () => {
  it("does nothing without a job (AWS and local development)", async () => {
    const fetch = vi.fn();
    await createIngestWaker({}, { fetch })();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("starts the job once per window", async () => {
    let clock = 0;
    const fetch = vi.fn(async () => new Response("{}"));
    const wake = createIngestWaker(
      { UPLOAD_INGEST_JOB: JOB },
      { fetch, accessToken: async () => "t", now: () => clock },
    );
    await wake();
    await wake();
    clock += 20_000;
    await wake();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[0]).toMatchObject([
      `https://run.googleapis.com/v2/${JOB}:run`,
      { method: "POST", headers: { Authorization: "Bearer t" } },
    ]);
  });

  it("logs a refusal, never throws, and lets the next file try again", async () => {
    const logs: unknown[] = [];
    const fetch = vi.fn(async () => new Response("", { status: 403 }));
    const wake = createIngestWaker(
      { UPLOAD_INGEST_JOB: JOB },
      { fetch, accessToken: async () => "t", now: () => 0, log: (_, fields) => logs.push(fields) },
    );
    await wake();
    await wake();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(logs).toEqual([
      { event: "ingest_job_start_failed", error: "Cloud Run refused (HTTP 403)." },
      { event: "ingest_job_start_failed", error: "Cloud Run refused (HTTP 403)." },
    ]);
  });

  it("checks the job name", () => {
    expect(ingestJobName({ UPLOAD_INGEST_JOB: JOB })).toBe(JOB);
    expect(() => ingestJobName({ UPLOAD_INGEST_JOB: "hypequery-ingest" })).toThrow(
      /UPLOAD_INGEST_JOB/,
    );
  });
});
