import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { cache } from "react";
import {
  DEPLOYMENT_BUNDLE_MANIFEST,
  deploymentBundleFiles as coreDeploymentBundleFiles,
  type VerifiedDeploymentSubmission,
} from "@hypequery/deployment";
import {
  prepareProtocolDeploymentBundleManifest,
  prepareProtocolDeploymentContractAnyVersion,
  prepareProtocolDeploymentReleaseEnvelope,
  type ProtocolDeploymentBundleManifest,
  type ProtocolDeploymentContractAnyVersion,
  type ProtocolDeploymentReleaseEnvelope,
} from "@hypequery/protocol";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { deploymentBundleFiles, deploymentBundles, deploymentReleases } from "@/db/schema";
import { SHA256_HEX } from "@/lib/id-patterns";
import { toPlainJson } from "@/lib/plain-json";
import type { CloudDeploymentPrincipal, CloudDeploymentTargetAccess } from "./access";
import { assertCloudMayPublish } from "./authoring";
import { principalCredentialId } from "./principal";

/**
 * Immutable releases in Postgres: a bundle, its files and the release row,
 * written once and read back only after every identity and byte checks out.
 * Activating one is the registry's (activation-registry.ts).
 */

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Every file a manifest declares besides `bundle.json`, with bundle-relative
 * paths: Core's order (deployment contract, business context, source files),
 * then artifacts. Intake refuses artifacts, but bundles stored before it did
 * may still list them, so stored rows are checked against them too.
 *
 * One list for writing and reading, so a file Core adds to the bundle (as
 * version 2 added `business-context.json`) is stored and verified rather than
 * silently left behind.
 */
function declaredBundleFiles(manifest: ProtocolDeploymentBundleManifest) {
  return [
    ...coreDeploymentBundleFiles(manifest).map(({ path, sha256, byteLength }) => ({
      path,
      sha256,
      byteLength,
    })),
    ...manifest.artifacts.map(({ path, sha256, byteLength }) => ({ path, sha256, byteLength })),
  ];
}

/** The manifest's own file: its canonical JSON and a newline. */
function manifestFile(canonical: string) {
  const bytes = Buffer.from(`${canonical}\n`);
  return {
    path: DEPLOYMENT_BUNDLE_MANIFEST,
    sha256: digest(bytes),
    byteLength: bytes.byteLength,
    bytes,
  };
}

/** A verified submission's files as stored, read again from disk and checked against the manifest. */
export async function bundleFiles(
  submission: VerifiedDeploymentSubmission<CloudDeploymentPrincipal>,
) {
  const manifest = manifestFile(
    prepareProtocolDeploymentBundleManifest(submission.bundle.manifest).canonical,
  );
  const files = [
    {
      path: manifest.path,
      sha256: manifest.sha256,
      byteLength: manifest.byteLength,
      contentsBase64: manifest.bytes.toString("base64"),
    },
  ];
  for (const file of declaredBundleFiles(submission.bundle.manifest)) {
    const bytes = await readFile(path.join(submission.bundle.directory, ...file.path.split("/")));
    if (bytes.byteLength !== file.byteLength || digest(bytes) !== file.sha256) {
      throw new Error(`Verified deployment bundle changed before persistence: ${file.path}`);
    }
    files.push({ ...file, contentsBase64: bytes.toString("base64") });
  }
  return files;
}

export interface VerifiedStoredDeploymentFile {
  readonly path: string;
  readonly sha256: string;
  readonly byteLength: number;
  readonly contentsBase64: string;
}

export interface VerifiedStoredDeploymentBundle {
  readonly identity: string;
  readonly manifest: ProtocolDeploymentBundleManifest;
  readonly contract: ProtocolDeploymentContractAnyVersion;
  readonly files: readonly VerifiedStoredDeploymentFile[];
}

export interface VerifiedStoredDeploymentRelease {
  readonly projectId: string;
  readonly release: ProtocolDeploymentReleaseEnvelope;
  readonly releaseIdentity: string;
  readonly bundle: VerifiedStoredDeploymentBundle;
}

/** A prepared release envelope names the release, its canonical bytes and the bundle expected. */
export function releaseEnvelopeMatches(
  prepared: ReturnType<typeof prepareProtocolDeploymentReleaseEnvelope>,
  expected: {
    readonly identity: string;
    readonly canonical: string;
    readonly bundleIdentity: string;
  },
): boolean {
  return (
    prepared.identity === expected.identity &&
    prepared.canonical === expected.canonical &&
    prepared.release.bundleIdentity === expected.bundleIdentity
  );
}

async function readStoredBundle(
  bundleIdentity: string,
): Promise<VerifiedStoredDeploymentBundle | undefined> {
  const bundleRows = await db
    .select()
    .from(deploymentBundles)
    .where(eq(deploymentBundles.identity, bundleIdentity))
    .limit(1);
  const bundle = bundleRows[0];
  if (!bundle) return undefined;
  const manifest = prepareProtocolDeploymentBundleManifest(bundle.manifest);
  if (manifest.identity !== bundleIdentity) return undefined;
  const contract = prepareProtocolDeploymentContractAnyVersion(bundle.contract);
  if (contract.identity !== manifest.manifest.deployment.identity) return undefined;
  const rows = await db
    .select()
    .from(deploymentBundleFiles)
    .where(eq(deploymentBundleFiles.bundleIdentity, bundleIdentity));
  const manifestOwn = manifestFile(manifest.canonical);
  const expectedFiles = new Map<string, { sha256: string; byteLength: number }>([
    [manifestOwn.path, manifestOwn],
    ...declaredBundleFiles(manifest.manifest).map((file) => [file.path, file] as const),
  ]);
  if (rows.length !== expectedFiles.size) return undefined;
  for (const row of rows) {
    const expected = expectedFiles.get(row.path);
    if (!expected || expected.sha256 !== row.sha256 || expected.byteLength !== row.byteLength) {
      return undefined;
    }
    expectedFiles.delete(row.path);
    const bytes = Buffer.from(row.contentsBase64, "base64");
    if (bytes.byteLength !== row.byteLength || digest(bytes) !== row.sha256) return undefined;
  }
  if (expectedFiles.size > 0) return undefined;
  return Object.freeze({
    identity: bundleIdentity,
    manifest: manifest.manifest,
    contract: contract.contract,
    files: Object.freeze(
      rows.map((row) =>
        Object.freeze({
          path: row.path,
          sha256: row.sha256,
          byteLength: row.byteLength,
          contentsBase64: row.contentsBase64,
        }),
      ),
    ),
  });
}

export interface StoreAndActivateReleaseInput {
  readonly access: CloudDeploymentTargetAccess;
  readonly principal: CloudDeploymentPrincipal;
  readonly releaseIdentity: string;
  readonly releaseCanonical: string;
  readonly release: ProtocolDeploymentReleaseEnvelope;
  readonly bundle: {
    readonly identity: string;
    readonly manifest: ProtocolDeploymentBundleManifest;
    readonly contract: ProtocolDeploymentContractAnyVersion;
  };
  readonly files: readonly VerifiedStoredDeploymentFile[];
  /** Where the release was authored; activating it makes the project's owner follow (0020 §5). */
  readonly source: "code" | "chat";
}

/**
 * Stores the bundle, its files and the release row, without activating. A
 * release that already exists must match what is being stored. `draftId` marks
 * a new release as born in a draft; an existing release keeps its provenance.
 */
export async function persistRelease(
  input: StoreAndActivateReleaseInput & { readonly draftId?: string },
): Promise<"accepted" | "already-exists"> {
  const { access, releaseIdentity } = input;
  // Storing claims nothing: the owner follows the release that goes live
  // (decision 0020 §5). A model that lives in a repository takes no app
  // release, though: only code, or a rollback to an older app one.
  if (input.source === "chat") await assertCloudMayPublish(access.projectId);
  await db
    .insert(deploymentBundles)
    .values({
      identity: input.bundle.identity,
      manifest: toPlainJson(input.bundle.manifest),
      contract: toPlainJson(input.bundle.contract),
    })
    .onConflictDoNothing();
  for (const file of input.files) {
    await db
      .insert(deploymentBundleFiles)
      .values({
        bundleIdentity: input.bundle.identity,
        ...file,
      })
      .onConflictDoNothing();
  }
  if (!(await readStoredBundle(input.bundle.identity))) {
    throw new Error("Persisted deployment bundle is incomplete or inconsistent.");
  }
  const inserted = await db
    .insert(deploymentReleases)
    .values({
      identity: releaseIdentity,
      bundleIdentity: input.bundle.identity,
      projectId: access.projectId,
      envelope: toPlainJson(input.release),
      canonical: input.releaseCanonical,
      createdByUserId: input.principal.userId,
      createdByCredentialId: principalCredentialId(input.principal),
      source: input.source,
      draftId: input.draftId,
    })
    .onConflictDoNothing()
    .returning({ identity: deploymentReleases.identity });
  let result: "accepted" | "already-exists" = "accepted";
  if (inserted.length === 0) {
    result = "already-exists";
    const existing = await db
      .select()
      .from(deploymentReleases)
      .where(eq(deploymentReleases.identity, releaseIdentity))
      .limit(1);
    const release = existing[0];
    if (
      !release ||
      release.bundleIdentity !== input.bundle.identity ||
      release.projectId !== access.projectId ||
      release.canonical !== input.releaseCanonical
    ) {
      throw new Error("Existing deployment release is inconsistent.");
    }
  }
  return result;
}

/** Where a stored release was authored ("code" or "chat"), or undefined if it isn't stored. */
export async function readReleaseSource(releaseIdentity: string) {
  const rows = await db
    .select({ source: deploymentReleases.source })
    .from(deploymentReleases)
    .where(eq(deploymentReleases.identity, releaseIdentity))
    .limit(1);
  return rows[0]?.source;
}

export const readVerifiedStoredDeploymentRelease = cache(
  async (releaseIdentity: string): Promise<VerifiedStoredDeploymentRelease | undefined> => {
    if (!SHA256_HEX.test(releaseIdentity)) return undefined;
    const rows = await db
      .select()
      .from(deploymentReleases)
      .where(eq(deploymentReleases.identity, releaseIdentity))
      .limit(1);
    const row = rows[0];
    if (!row) return undefined;
    const bundle = await readStoredBundle(row.bundleIdentity);
    if (!bundle) return undefined;
    const prepared = prepareProtocolDeploymentReleaseEnvelope(row.envelope);
    if (
      !releaseEnvelopeMatches(prepared, {
        identity: releaseIdentity,
        canonical: row.canonical,
        bundleIdentity: bundle.identity,
      })
    )
      return undefined;
    return Object.freeze({
      projectId: row.projectId,
      release: prepared.release,
      releaseIdentity,
      bundle,
    });
  },
);
