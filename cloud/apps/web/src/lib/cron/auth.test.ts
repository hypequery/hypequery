import { describe, expect, it, vi } from "vitest";

import { isCronRequest, runCronJob } from "./auth";

const SECRET = "cron-secret-0123456789abcdef";
const env = { CRON_SECRET: SECRET };

function request(authorization?: string) {
  return new Request("https://cloud.hypequery.com/api/cron/agent-feedback/cluster", {
    headers: authorization ? { authorization } : {},
  });
}

describe("isCronRequest", () => {
  it("accepts only Vercel's bearer secret", () => {
    expect(isCronRequest(request(`Bearer ${SECRET}`), env)).toBe(true);
    expect(isCronRequest(request(`Bearer ${SECRET}x`), env)).toBe(false);
    expect(isCronRequest(request(`bearer ${SECRET.toUpperCase()}`), env)).toBe(false);
    expect(isCronRequest(request(SECRET), env)).toBe(false);
    expect(isCronRequest(request(), env)).toBe(false);
  });

  it("refuses everything when no usable secret is configured", () => {
    expect(isCronRequest(request("Bearer "), {})).toBe(false);
    expect(isCronRequest(request("Bearer undefined"), {})).toBe(false);
    expect(isCronRequest(request("Bearer short"), { CRON_SECRET: "short" })).toBe(false);
  });
});

describe("runCronJob", () => {
  it("runs the job only for cron and returns its result", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const job = vi.fn().mockResolvedValue({ clustered: 3 });
    const refused = await runCronJob(request("Bearer nope"), "job", job, env);
    expect(refused.status).toBe(401);
    expect(job).not.toHaveBeenCalled();

    const ran = await runCronJob(request(`Bearer ${SECRET}`), "job", job, env);
    expect(ran.status).toBe(200);
    await expect(ran.json()).resolves.toEqual({ ok: true, clustered: 3 });
    info.mockRestore();
  });

  it("hides a failure's detail from the caller", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await runCronJob(
      request(`Bearer ${SECRET}`),
      "job",
      async () => {
        throw new Error("postgres://app:pw@db/internal");
      },
      env,
    );
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("postgres://");
    error.mockRestore();
  });
});
