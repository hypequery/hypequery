import { afterEach, expect, it, vi } from "vitest";
import { onboardingApi } from "./client";

afterEach(() => vi.unstubAllGlobals());

const answer = (body: unknown, status = 200) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(body, { status })),
  );

it("tells an organisation without a project from a load that failed", async () => {
  answer({ error: "Project not found." }, 404);
  await expect(onboardingApi.project()).resolves.toBeNull();
  answer({ error: "Could not load the deployment target." }, 500);
  await expect(onboardingApi.project()).rejects.toThrow("Could not load the deployment target.");
});
