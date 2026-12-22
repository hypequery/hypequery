import { createHash } from "node:crypto";
import {
  prepareProtocolBusinessContext,
  prepareProtocolDeploymentContractAnyVersion,
  prepareProtocolDeploymentBundleManifest,
  validateProtocolDeploymentReleaseTarget,
  type ProtocolBusinessContext,
  type ProtocolDeploymentBundleManifest,
  type ProtocolDeploymentContractAnyVersion,
  type ProtocolDeploymentReleaseTarget,
} from "@hypequery/protocol";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  deploymentActivations,
  deploymentBundleFiles,
  deploymentBundles,
  deploymentReleases,
  projects,
} from "@/db/schema";
import { protocolNameOfTarget } from "@/lib/projects/protocol-target";

export interface ActiveDeploymentContract {
  readonly deployment: ProtocolDeploymentContractAnyVersion;
  readonly activationRevision: string;
  readonly releaseIdentity: string;
  /**
   * Reviewed business context published with the release (a version 2
   * bundle's `business-context.json`), or absent when the release has none.
   * Guidance for agents only: the data plane never reads it. Organisation
   * notes, so served to internal callers only (decision 0024 §1).
   */
  readonly businessContext?: ProtocolBusinessContext;
}

/**
 * Business context by bundle identity. Bundles are immutable and
 * content-addressed, so an entry is never stale; the bound only limits memory
 * (each document is at most 1 MiB, most are a few KiB).
 */
const BUSINESS_CONTEXT_CACHE_ENTRIES = 32;
const businessContexts = new Map<string, ProtocolBusinessContext>();

/**
 * The release's business context, verified against the manifest that declares
 * it (a published release here, a draft's in `readDraftDeploymentContract`):
 * the stored bytes must match the declared digest and length, and the
 * document must hash to the declared identity. Anything else is treated as no
 * context rather than served, because an agent would read it as the
 * organisation's reviewed definitions.
 */
export async function readBundleBusinessContext(
  bundleIdentity: string,
  manifest: ProtocolDeploymentBundleManifest,
): Promise<ProtocolBusinessContext | undefined> {
  const declared = manifest.businessContext;
  if (!declared) return undefined;
  const cached = businessContexts.get(bundleIdentity);
  if (cached) return cached;
  const rows = await db
    .select({ contentsBase64: deploymentBundleFiles.contentsBase64 })
    .from(deploymentBundleFiles)
    .where(
      and(
        eq(deploymentBundleFiles.bundleIdentity, bundleIdentity),
        eq(deploymentBundleFiles.path, declared.path),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row) return undefined;
  const bytes = Buffer.from(row.contentsBase64, "base64");
  if (
    bytes.byteLength !== declared.byteLength ||
    createHash("sha256").update(bytes).digest("hex") !== declared.sha256
  ) {
    return undefined;
  }
  let prepared;
  try {
    prepared = prepareProtocolBusinessContext(JSON.parse(bytes.toString("utf8")));
  } catch {
    return undefined;
  }
  if (prepared.identity !== declared.identity) return undefined;
  businessContexts.set(bundleIdentity, prepared.context);
  if (businessContexts.size > BUSINESS_CONTEXT_CACHE_ENTRIES) {
    const oldest = businessContexts.keys().next();
    if (!oldest.done) businessContexts.delete(oldest.value);
  }
  return prepared.context;
}

/**
 * The contract currently serving a target, read as one row.
 *
 * The app used to reach the same value by materializing the release: every
 * bundle file decoded out of Postgres, written into a temporary directory,
 * re-hashed by `verifyDeploymentBundle`, then deleted. That existed to put
 * runtime artifacts on a disk a sandbox could read. With named queries
 * descoped there are no artifacts to place, and the contract has always been
 * its own `jsonb` column — so the whole detour was serving a purpose that no
 * longer exists.
 *
 * Content addressing is still checked, on exactly what is read. The manifest
 * must hash to the bundle identity it is stored under, and the contract must
 * hash to the identity the manifest declares for it. Both are single documents,
 * so this is two canonicalisations rather than a pass over every artifact and
 * every file of the customer's source snapshot.
 *
 * What is deliberately *not* checked here is the stored file rows. Nothing in
 * this path reads them, and verifying bytes we do not use would be a cost
 * without a claim. `readVerifiedStoredDeploymentRelease` still exists, still
 * verifies all of them, and is still what the source viewer and drift
 * detection use.
 */
export async function readActiveDeploymentContract(
  targetInput: ProtocolDeploymentReleaseTarget,
): Promise<ActiveDeploymentContract | undefined> {
  return readPublishedDeploymentContract(targetInput);
}

/** Only activated history is a published source; stored or staged releases are excluded. */
export async function readPublishedDeploymentContract(
  targetInput: ProtocolDeploymentReleaseTarget,
  revision?: string,
): Promise<ActiveDeploymentContract | undefined> {
  const protocolName = protocolNameOfTarget(validateProtocolDeploymentReleaseTarget(targetInput));
  if (protocolName === null) return undefined;
  const rows = await db
    .select({
      activationRevision: deploymentActivations.revision,
      releaseIdentity: deploymentActivations.releaseIdentity,
      bundleIdentity: deploymentBundles.identity,
      manifest: deploymentBundles.manifest,
      contract: deploymentBundles.contract,
    })
    .from(projects)
    .innerJoin(
      deploymentActivations,
      and(
        eq(deploymentActivations.projectId, projects.id),
        revision
          ? eq(deploymentActivations.revision, revision)
          : eq(deploymentActivations.revision, projects.currentRevision),
      ),
    )
    .innerJoin(
      deploymentReleases,
      eq(deploymentReleases.identity, deploymentActivations.releaseIdentity),
    )
    .innerJoin(deploymentBundles, eq(deploymentBundles.identity, deploymentReleases.bundleIdentity))
    .where(eq(projects.protocolName, protocolName))
    .limit(1);

  const row = rows[0];
  if (!row) return undefined;

  const manifest = prepareProtocolDeploymentBundleManifest(row.manifest);
  if (manifest.identity !== row.bundleIdentity) return undefined;
  const contract = prepareProtocolDeploymentContractAnyVersion(row.contract);
  if (contract.identity !== manifest.manifest.deployment.identity) return undefined;

  const businessContext = await readBundleBusinessContext(row.bundleIdentity, manifest.manifest);

  return Object.freeze({
    deployment: contract.contract,
    activationRevision: row.activationRevision,
    releaseIdentity: row.releaseIdentity,
    ...(businessContext ? { businessContext } : {}),
  });
}
