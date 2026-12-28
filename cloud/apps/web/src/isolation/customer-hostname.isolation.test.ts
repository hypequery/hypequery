import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/db";
import { organization, organizationSubscriptions, projects } from "@/db/schema";
import { ProjectExistsError, provisionDeploymentTarget } from "@/lib/projects/provisioning";

const prefix = `iso-host-${randomUUID().slice(0, 8)}`;
const first = { id: randomUUID(), slug: prefix };
const second = { id: randomUUID(), slug: `${prefix}-orders` };

beforeAll(async () => {
  await db
    .insert(organization)
    .values([first, second].map((org) => ({ ...org, name: org.slug, createdAt: new Date() })));
  // `first` holds several projects; only Scale has no project limit.
  // The row is removed with the organization (cascade).
  await db.insert(organizationSubscriptions).values({ organizationId: first.id, plan: "pro" });
});

afterAll(async () => {
  await db.delete(organization).where(inArray(organization.id, [first.id, second.id]));
});

describe("customer hostname allocation", () => {
  it("adds a short suffix only when flattened names collide across organizations", async () => {
    const a = await provisionDeploymentTarget(first, {
      project: { name: "Orders staging", slug: "orders-staging" },
    });
    const b = await provisionDeploymentTarget(second, {
      project: { name: "Staging", slug: "staging" },
    });
    expect(a.project.endpointSlug).toBe(`${prefix}-orders-staging`);
    expect(b.project.endpointSlug).toMatch(new RegExp(`^${prefix}-orders-staging-[a-f0-9]{8}$`));
  });

  it("returns one stable hostname to concurrent writers of the same target", async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        provisionDeploymentTarget(first, {
          project: { name: "Concurrent", slug: "concurrent" },
        }),
      ),
    );
    expect(new Set(results.map((result) => result.project.id)).size).toBe(1);
    expect(results.every((result) => result.project.endpointSlug === `${prefix}-concurrent`)).toBe(
      true,
    );
  });

  it("gives a new project's slug to one of its concurrent creators and refuses the rest", async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () =>
        provisionDeploymentTarget(first, {
          project: { name: "Only one", slug: "only-one" },
          mustBeNew: true,
        }),
      ),
    );
    const refused = results.flatMap((result) =>
      result.status === "rejected" ? [result.reason as unknown] : [],
    );
    expect(refused).toHaveLength(4);
    for (const reason of refused) expect(reason).toBeInstanceOf(ProjectExistsError);
  });

  it("preserves hostnames on rename and uses the current organization slug for new projects", async () => {
    const target = await provisionDeploymentTarget(first, {
      project: { name: "Rename", slug: "rename" },
    });
    await db
      .update(organization)
      .set({ slug: `${prefix}-renamed` })
      .where(eq(organization.id, first.id));
    await db.update(projects).set({ slug: "renamed" }).where(eq(projects.id, target.project.id));
    const again = await provisionDeploymentTarget(
      { ...first, slug: `${prefix}-renamed` },
      {
        project: { name: "Renamed", slug: "renamed" },
      },
    );
    expect(again.project.endpointSlug).toBe(target.project.endpointSlug);
    const staging = await provisionDeploymentTarget(
      { ...first, slug: `${prefix}-renamed` },
      { project: { name: "Staging", slug: "staging" } },
    );
    expect(staging.project.id).not.toBe(target.project.id);
    expect(staging.project.endpointSlug).toBe(`${prefix}-renamed-staging`);
  });
});
