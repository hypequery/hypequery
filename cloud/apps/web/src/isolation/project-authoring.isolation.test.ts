import { randomBytes } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { db } from "@/db";
import { deploymentActivations, projects } from "@/db/schema";
import { readActivationState } from "@/lib/control-plane/activation-state";
import { claimProjectAuthoringSource } from "@/lib/control-plane/authoring";
import { purgeIsolationRows, seedOrganisation, type SeededOrganisation } from "./fixtures";

let acme: SeededOrganisation;

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("authoring-acme");
});

afterAll(purgeIsolationRows);

describe("claiming a project's authoring source", () => {
  const owner = async () => {
    const [row] = await db
      .select({ managedBy: projects.managedBy })
      .from(projects)
      .where(eq(projects.id, acme.staging.id));
    return row!.managedBy;
  };

  beforeEach(async () => {
    await db
      .update(projects)
      .set({ managedBy: null, onboardingPreference: null, currentRevision: null })
      .where(eq(projects.id, acme.staging.id));
  });

  it("claims a project that has no onboarding preference while preparing", async () => {
    await claimProjectAuthoringSource(acme.staging.id, "chat", { preparing: true });
    expect(await owner()).toBe("chat");
  });

  it("leaves an assisted code setup unowned while it prepares a model", async () => {
    await db
      .update(projects)
      .set({ onboardingPreference: { deployment: "code", startingPoint: "assisted" } })
      .where(eq(projects.id, acme.staging.id));
    await claimProjectAuthoringSource(acme.staging.id, "chat", { preparing: true });
    expect(await owner()).toBeNull();
    await claimProjectAuthoringSource(acme.staging.id, "chat");
    expect(await owner()).toBe("chat");
  });

  it("never changes an owner", async () => {
    await claimProjectAuthoringSource(acme.staging.id, "code");
    await claimProjectAuthoringSource(acme.staging.id, "chat");
    expect(await owner()).toBe("code");
  });
});

describe("whether an activation is a restore", () => {
  it("follows the recorded action when a release is live a second time", async () => {
    const { id, revision } = acme.production;
    const first = await readActivationState(id, revision);
    // Recorded without an action, and live once.
    expect(first).toMatchObject({ restored: false });

    let previousRevision = revision;
    const activate = async (action: "publish" | "rollback") => {
      const next = randomBytes(32).toString("hex");
      await db.insert(deploymentActivations).values({
        revision: next,
        projectId: id,
        releaseIdentity: first!.releaseIdentity,
        previousRevision,
        previousReleaseIdentity: first!.releaseIdentity,
        action,
        activatedAt: new Date(),
      });
      previousRevision = next;
      return readActivationState(id, next);
    };
    expect(await activate("publish")).toMatchObject({ restored: false });
    expect(await activate("rollback")).toMatchObject({ restored: true });
    // Another project's activation is never read.
    expect(await readActivationState(acme.staging.id, revision)).toBeNull();
  });
});
