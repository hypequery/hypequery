import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/db";
import { deploymentDrafts, onboardingEntries, semanticDrafts } from "@/db/schema";
import { createManagementToken } from "@/lib/management-tokens/store";
import { handleOperationRequest } from "@/lib/operations/http";
import type { OnboardingEntry } from "@/lib/semantic-draft/ledger/ledger";
import { toPlainJson } from "@/lib/plain-json";
import { contract, purgeIsolationRows, seedOrganisation, type SeededProject } from "./fixtures";

/**
 * A draft's evidence ledger and query replay on `/v1`, against a
 * real, migrated Postgres. A member reads their own project's draft, vetted
 * for the provider boundary, and never another project's or organisation's.
 */

let a: Awaited<ReturnType<typeof seedOrganisation>>;
let b: Awaited<ReturnType<typeof seedOrganisation>>;
let token: string;
let draftA: string;
let draftB: string;
const SAMPLE = "ann@example.com";

async function seedDraft(project: SeededProject, ownerId: string, claim: string) {
  const id = randomUUID();
  const entry: OnboardingEntry = {
    id: `entry-${id}`,
    logicalKey: "decision:statuses:users",
    kind: "decision",
    claim,
    evidence: "Explicit onboarding answer recorded by a project member.",
    proof: { sql: "SELECT secret_proof", result: [SAMPLE], at: new Date().toISOString() },
    confidence: "medium",
    impact: "Business definition chosen.",
    appliesTo: { tables: ["users"], measures: [] },
    status: "active",
    fingerprint: "raw-fingerprint",
    recordedAt: new Date().toISOString(),
  };
  await db.insert(deploymentDrafts).values({
    id,
    projectId: project.id,
    name: `evidence-${id}`,
    source: "chat",
    createdByUserId: ownerId,
  });
  await db.insert(semanticDrafts).values({
    deploymentDraftId: id,
    projectId: project.id,
    createdByUserId: ownerId,
    updatedByUserId: ownerId,
    contract: toPlainJson(contract(project.table)) as never,
    schema: {
      database: "default",
      truncated: false,
      tables: [
        {
          name: "users",
          comment: "",
          columns: [
            {
              name: "email",
              type: "String",
              comment: "",
              supported: true,
              stats: { distinct: 1, samples: [SAMPLE] },
            },
          ],
        },
      ],
    } as never,
    onboardingEntryIds: [entry.id],
  });
  await db
    .insert(onboardingEntries)
    .values({ projectId: project.id, draftId: id, id: entry.id, entry });
  return id;
}

beforeAll(async () => {
  await purgeIsolationRows();
  a = await seedOrganisation("evidence-a");
  b = await seedOrganisation("evidence-b");
  draftA = await seedDraft(a.production, a.ownerId, `Exclude ${SAMPLE} from A.`);
  draftB = await seedDraft(b.production, b.ownerId, "Organisation B's private decision.");
  token = (
    await createManagementToken({
      userId: a.ownerId,
      organizationId: a.organizationId,
      label: "isolation",
      createdVia: "cli",
    })
  ).token;
});

afterAll(purgeIsolationRows);

function v1(path: string, json?: Record<string, unknown>) {
  const url = new URL(`http://localhost:3000/v1/${path}`);
  return handleOperationRequest(
    new Request(url, {
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(json ? { method: "POST", body: JSON.stringify(json) } : {}),
    }),
    url.pathname.slice("/v1/".length).split("/"),
  );
}

async function body(response: Response) {
  return (await response.json()) as Record<string, unknown> & { error?: { code: string } };
}

// Replay runs queries, so it is a POST with its input in the body.
const replay = { releaseIdentity: "release", publishedRevision: "revision" };

describe("drafts.evidence and drafts.replay across organisations", () => {
  it("reads the member's own draft's ledger, vetted for the provider boundary", async () => {
    const response = await v1(`projects/${a.production.slug}/drafts/${draftA}/evidence`);
    expect(response.status).toBe(200);
    const result = await body(response);
    const text = JSON.stringify(result);
    // The default policy holds back a detected email; proof and fingerprints never leave.
    expect(text).not.toContain(SAMPLE);
    expect(text).not.toContain("secret_proof");
    expect(text).not.toContain("raw-fingerprint");
    expect(result).toMatchObject({
      samplePolicy: "detected",
      omitted: 0,
      entries: [
        {
          claim: "Exclude [withheld] from A.",
          hasProof: true,
          withheld: ["proof", "sample-values"],
        },
      ],
    });
  });

  it("never reads another organisation's draft, through either project", async () => {
    for (const response of [
      await v1(`projects/${a.production.slug}/drafts/${draftB}/evidence`),
      await v1(`projects/${a.production.slug}/drafts/${draftB}/replay`, replay),
    ]) {
      expect(response.status).toBe(404);
      const result = await body(response);
      expect(result.error?.code).toBe("DRAFT_NOT_FOUND");
      expect(JSON.stringify(result)).not.toContain("Organisation B");
    }
    // B's project has the same slug as A's, which is what it resolves to here.
    expect(b.production.slug).toBe(a.production.slug);
    const response = await v1(`projects/${b.production.slug}/drafts/${draftB}/evidence`);
    const result = await body(response);
    expect(result.error?.code).toBe("DRAFT_NOT_FOUND");
    expect(JSON.stringify(result)).not.toContain("Organisation B");
  });

  it("never reads a draft through a sibling project of the same organisation", async () => {
    for (const response of [
      await v1(`projects/${a.other.slug}/drafts/${draftA}/evidence`),
      await v1(`projects/${a.other.slug}/drafts/${draftA}/replay`, replay),
    ]) {
      expect((await body(response)).error?.code).toBe("DRAFT_NOT_FOUND");
    }
  });

  it("refuses to replay a draft with no saved release", async () => {
    const response = await v1(`projects/${a.production.slug}/drafts/${draftA}/replay`, replay);
    expect((await body(response)).error?.code).toBe("DRAFT_NOT_READY");
  });

  it("no longer answers replay as a GET, which a read-only grant or a link could reach", async () => {
    const response = await v1(
      `projects/${a.production.slug}/drafts/${draftA}/replay?releaseIdentity=release&publishedRevision=revision`,
    );
    expect((await body(response)).error?.code).toBe("OPERATION_NOT_FOUND");
  });
});
