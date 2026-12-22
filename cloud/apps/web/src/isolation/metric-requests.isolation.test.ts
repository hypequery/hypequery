import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Metric requests against a real Postgres: analysts' requests are scoped to
 * their project, deduplicated while open, capped per member, and only an open
 * request in the builder's own project can be resolved.
 */

import { createPublishedThread, deleteThread } from "@/lib/assistant/threads";
import {
  MAX_OPEN_METRIC_REQUESTS,
  MetricRequestError,
  listMetricRequests,
  recordMetricRequest,
  resolveMetricRequest,
} from "@/lib/assistant/metric-requests";
import {
  addMember,
  purgeIsolationRows,
  seedOrganisation,
  seedUser,
  type SeededOrganisation,
} from "./fixtures";

let acme: SeededOrganisation;
let globex: SeededOrganisation;
let analyst: string;

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("acme");
  globex = await seedOrganisation("globex");
  analyst = await seedUser("acme-analyst");
  await addMember(acme.organizationId, analyst, "member");
});
afterAll(purgeIsolationRows);

describe("metric requests (real Postgres)", () => {
  it("records a request, lists it in its project only, and resolves it once", async () => {
    const projectId = acme.production.id;
    const threadId = await createPublishedThread({ projectId, userId: analyst }, "Retention");
    const { id } = await recordMetricRequest({
      projectId,
      userId: analyst,
      request: "  Net revenue retention by signup cohort ",
      threadId,
    });
    // Asking again while it is open returns the same request.
    expect(
      await recordMetricRequest({
        projectId,
        userId: analyst,
        request: "net revenue retention by signup cohort",
      }),
    ).toEqual({ id });

    const listed = await listMetricRequests(projectId, "open");
    expect(listed).toEqual([
      expect.objectContaining({
        id,
        request: "Net revenue retention by signup cohort",
        authorName: analyst,
        authorEmail: `${analyst}@isolation.test`,
        createdAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
        resolvedAt: null,
      }),
    ]);
    expect(await listMetricRequests(acme.staging.id, "open")).toEqual([]);
    expect(await listMetricRequests(globex.production.id, "open")).toEqual([]);

    // The chat can go; the request stays.
    await deleteThread({ projectId, userId: analyst }, threadId);
    expect(await listMetricRequests(projectId, "open")).toHaveLength(1);

    // Another project's builder can't touch it.
    const outsider = { id, userId: globex.ownerId, resolution: "dismissed" as const };
    expect(await resolveMetricRequest({ ...outsider, projectId: globex.production.id })).toBe(
      false,
    );

    const resolution = { projectId, id, userId: acme.ownerId, resolution: "drafted" as const };
    expect(await resolveMetricRequest(resolution)).toBe(true);
    expect(await resolveMetricRequest(resolution)).toBe(false);
    expect(await listMetricRequests(projectId, "open")).toEqual([]);

    // Once resolved, the same ask is a new request.
    const again = await recordMetricRequest({
      projectId,
      userId: analyst,
      request: "Net revenue retention by signup cohort",
    });
    expect(again.id).not.toBe(id);
    await resolveMetricRequest({ ...resolution, id: again.id, resolution: "dismissed" });
  });

  it("caps a member's open requests per project, newest listed first", async () => {
    const projectId = acme.other.id;
    for (let i = 0; i < MAX_OPEN_METRIC_REQUESTS; i += 1) {
      await recordMetricRequest({ projectId, userId: analyst, request: `Metric ${i}` });
    }
    await expect(
      recordMetricRequest({ projectId, userId: analyst, request: "One more" }),
    ).rejects.toBeInstanceOf(MetricRequestError);
    // The cap is per member: the owner can still ask.
    await recordMetricRequest({ projectId, userId: acme.ownerId, request: "Owner's metric" });
    const listed = await listMetricRequests(projectId, "open");
    expect(listed).toHaveLength(MAX_OPEN_METRIC_REQUESTS + 1);
    expect(listed[0]!.request).toBe("Owner's metric");
  });
});
