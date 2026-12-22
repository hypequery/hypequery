import { eq, inArray } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/clickhouse/connection-store", () => ({
  getStoredClickHouseConnection: async () => ({
    host: "https://example.com",
    database: "default",
    username: "reader",
    password: "not-used",
  }),
}));
vi.mock("@hypequery/onboard-engine/introspection", async (original) => ({
  ...(await original<typeof import("@hypequery/onboard-engine/introspection")>()),
  discoverSchema: async () => ({ database: "default", tables: [], truncated: false }),
}));

import { db } from "@/db";
import { projects } from "@/db/schema";
import { claimProjectAuthoringSource } from "@/lib/control-plane/authoring";
import {
  readOnboardingPreference,
  saveOnboardingPreference,
} from "@/lib/onboarding/preference-store";
import {
  createWorkingDraft,
  loadOrCreateDraft,
  readDraft,
  saveDraftContract,
} from "@/lib/semantic-draft/draft/store";
import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";
import { purgeIsolationRows, seedOrganisation, type SeededOrganisation } from "./fixtures";

let org: SeededOrganisation;
let projectId: string;
const code = { deployment: "code", startingPoint: "assisted" } as const;
const ui = { deployment: "ui", startingPoint: "assisted" } as const;
const target = () =>
  ({
    project: { id: projectId },
    target: org.production.target,
  }) as ProvisionedDeploymentTarget;
const preferenceInput = () => ({
  projectId,
  organizationId: org.organizationId,
  preference: code,
  expectedPreference: null,
});
const mode = async () =>
  (
    await db.select({ mode: projects.managedBy }).from(projects).where(eq(projects.id, projectId))
  )[0]?.mode;

beforeEach(async () => {
  await purgeIsolationRows();
  org = await seedOrganisation("onboarding");
  projectId = org.production.id;
  await db
    .update(projects)
    .set({ currentRevision: null })
    .where(inArray(projects.id, [org.production.id, org.staging.id]));
});
afterEach(purgeIsolationRows);

describe("project onboarding intent and ownership", () => {
  it("persists the first choice from SQL NULL and refuses stale or foreign writes", async () => {
    expect(
      await saveOnboardingPreference({ ...preferenceInput(), organizationId: "foreign" }),
    ).toBe(false);
    expect(await saveOnboardingPreference(preferenceInput())).toBe(true);
    expect(await readOnboardingPreference(projectId)).toEqual(code);
    expect(await saveOnboardingPreference({ ...preferenceInput(), preference: ui })).toBe(false);
    expect(
      await saveOnboardingPreference({
        ...preferenceInput(),
        preference: ui,
        expectedPreference: code,
      }),
    ).toBe(true);
  });
  it("keeps assisted code working copies editable without claiming chat, and a code owner locks them", async () => {
    await saveOnboardingPreference(preferenceInput());
    const draft = await createWorkingDraft(target(), org.ownerId);
    expect(await mode()).toBeNull();
    await loadOrCreateDraft(target(), org.ownerId, draft.deploymentDraftId);
    expect(await mode()).toBeNull();
    await saveDraftContract(
      org.production.id,
      draft.contract,
      org.ownerId,
      draft.deploymentDraftId,
      draft.revision,
    );
    // A preparing claim leaves the project unowned (decision 0020: the owner follows the live release).
    await claimProjectAuthoringSource(org.production.id, "chat", { preparing: true });
    expect(await mode()).toBeNull();
    // A code release going live is what makes it code-owned; then the app edits are refused.
    await db.update(projects).set({ managedBy: "code" }).where(eq(projects.id, projectId));
    await expect(
      saveDraftContract(
        org.production.id,
        draft.contract,
        org.ownerId,
        draft.deploymentDraftId,
        draft.revision + 1,
      ),
    ).rejects.toThrow();
    expect((await readDraft(org.production.id, draft.deploymentDraftId))?.revision).toBe(
      draft.revision + 1,
    );
    expect(
      await saveOnboardingPreference({
        ...preferenceInput(),
        preference: ui,
        expectedPreference: code,
      }),
    ).toBe(false);
  });
  it("marks a UI project built in the app on its first draft, and a claim never changes an owner", async () => {
    await saveOnboardingPreference({ ...preferenceInput(), preference: ui });
    await createWorkingDraft(target(), org.ownerId);
    expect(await mode()).toBe("chat");
    await claimProjectAuthoringSource(org.production.id, "code");
    expect(await mode()).toBe("chat");
    expect(await saveOnboardingPreference({ ...preferenceInput(), expectedPreference: ui })).toBe(
      false,
    );
  });
  it("claims an assisted code setup for the app once the project is live", async () => {
    await saveOnboardingPreference(preferenceInput());
    await db
      .update(projects)
      .set({ currentRevision: org.production.revision })
      .where(eq(projects.id, projectId));
    await claimProjectAuthoringSource(org.production.id, "chat", { preparing: true });
    expect(await mode()).toBe("chat");
  });
  it("leaves a sibling project's assisted setup unowned when another project goes live", async () => {
    await saveOnboardingPreference(preferenceInput());
    await db
      .update(projects)
      .set({ currentRevision: org.staging.revision })
      .where(eq(projects.id, org.staging.id));
    await claimProjectAuthoringSource(org.production.id, "chat", { preparing: true });
    expect(await mode()).toBeNull();
  });
});
