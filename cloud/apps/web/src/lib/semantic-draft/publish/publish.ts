import { reusableMeasureChecks, verifyMeasures } from "@hypequery/onboard-engine/measure-checks";
import type { OnboardingResolution } from "@/lib/semantic-draft/issues/issues";
import { createHash } from "node:crypto";
import {
  DEPLOYMENT_BUNDLE_BUSINESS_CONTEXT,
  DEPLOYMENT_BUNDLE_CONTRACT,
  DEPLOYMENT_BUNDLE_MANIFEST,
} from "@hypequery/deployment";
import {
  ProtocolBusinessContextError,
  prepareProtocolBusinessContext,
  prepareProtocolDeploymentBundleManifest,
  prepareProtocolDeploymentReleaseEnvelope,
  type ProtocolDeploymentContractAnyVersion,
  type ProtocolDeploymentReleaseTarget,
} from "@hypequery/protocol";
import { prepareAuthoredContract } from "@/lib/contracts";
import { getStoredClickHouseConnection } from "@/lib/clickhouse/connection-store";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import {
  type StoreAndActivateReleaseInput,
  type VerifiedStoredDeploymentFile,
} from "@/lib/control-plane/postgres";
import { createAuthorizedDiscoveryExecutor } from "@/lib/mcp-catalog/discovery";
import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";
import { gateExecution, staticGates, type GateResult } from "../checks/gates";
import { queryClickHouse } from "@/lib/clickhouse/test-connection";
import type { BusinessProfile } from "../draft/business-profile";
import { businessProfileToProtocolContext } from "../draft/business-context";

export type ChatBundle = Pick<
  StoreAndActivateReleaseInput,
  "releaseIdentity" | "releaseCanonical" | "release" | "bundle" | "files"
>;

function bundleFile(path: string, text: string): VerifiedStoredDeploymentFile {
  const bytes = Buffer.from(text);
  return {
    path,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    byteLength: bytes.byteLength,
    contentsBase64: bytes.toString("base64"),
  };
}

/**
 * The same closed bundle the CLI uploads, minus source and artifacts:
 * `bundle.json`, `deployment.json` and, when the draft's business profile says
 * anything, `business-context.json` (a version 2 bundle, as `hypequery deploy`
 * writes for a `defineCloudPublication` export). Each file is canonical JSON
 * plus one newline. The context is part of the bundle identity, so a
 * glossary-only change is a new release, and rollback restores both together.
 *
 * Throws `ProtocolBusinessContextError` for a profile Core refuses.
 */
export function buildChatBundle(
  contract: unknown,
  target: ProtocolDeploymentReleaseTarget,
  businessProfile: BusinessProfile = {},
): ChatBundle {
  // The lowest version that can express it (RFC 0015): contract 3 only with
  // a contract 3 feature, so an unchanged model keeps its contract 2 identity.
  const deployment = prepareAuthoredContract(contract);
  const deploymentFile = bundleFile(DEPLOYMENT_BUNDLE_CONTRACT, `${deployment.canonical}\n`);
  const document = businessProfileToProtocolContext(businessProfile);
  const context = document ? prepareProtocolBusinessContext(document) : undefined;
  const contextFile = context
    ? bundleFile(DEPLOYMENT_BUNDLE_BUSINESS_CONTEXT, `${context.canonical}\n`)
    : undefined;
  const manifest = prepareProtocolDeploymentBundleManifest({
    kind: "hypequery-deployment-bundle",
    version: context ? 2 : 1,
    deployment: {
      path: deploymentFile.path,
      sha256: deploymentFile.sha256,
      byteLength: deploymentFile.byteLength,
      identity: deployment.identity,
    },
    ...(context && contextFile
      ? {
          businessContext: {
            path: contextFile.path,
            sha256: contextFile.sha256,
            byteLength: contextFile.byteLength,
            identity: context.identity,
          },
        }
      : {}),
    artifacts: [],
  });
  const release = prepareProtocolDeploymentReleaseEnvelope({
    kind: "hypequery-deployment-release",
    version: 1,
    bundleIdentity: manifest.identity,
    target,
  });
  return {
    releaseIdentity: release.identity,
    releaseCanonical: release.canonical,
    release: release.release,
    bundle: {
      identity: manifest.identity,
      manifest: manifest.manifest,
      contract: deployment.contract,
    },
    files: [
      bundleFile(DEPLOYMENT_BUNDLE_MANIFEST, `${manifest.canonical}\n`),
      deploymentFile,
      ...(contextFile ? [contextFile] : []),
    ],
  };
}

/** Content identity of a draft, or null while it is not a valid contract. */
export function draftIdentityOf(contract: unknown): string | null {
  try {
    return prepareAuthoredContract(contract).identity;
  } catch {
    return null;
  }
}

const DISCOVERY_PROBE_TENANT = "hypequery-discovery-check";

/**
 * Gate 5: an MCP client of this project would list every dataset with
 * its description. Runs on the prepared contract before anything is stored.
 */
export async function gateDiscovery(
  contract: ProtocolDeploymentContractAnyVersion,
  bundle: ChatBundle,
  userId: string,
): Promise<GateResult> {
  const issues: { path: string; message: string }[] = [];
  try {
    const executor = createAuthorizedDiscoveryExecutor(
      {
        deployment: contract,
        // Provisional: nothing is active yet, and this generation is never cached.
        activationRevision: bundle.releaseIdentity,
        releaseIdentity: bundle.releaseIdentity,
      },
      {
        principal: { subject: userId, roles: [], scopes: [] },
        // A tenant-scoped dataset is listed to every client that names a
        // tenant, so the check names one; it reads metadata only, never rows.
        tenantId: DISCOVERY_PROBE_TENANT,
      },
    );
    await executor.listTools();
    const response = await executor.callTool("list_datasets", {});
    const first = response.content[0];
    const listing =
      !response.isError && first?.type === "text"
        ? (JSON.parse(first.text) as { datasets?: { name: string; description: string }[] })
        : {};
    contract.datasets.forEach((dataset, index) => {
      if (!dataset.endpoint) return; // A relationship dependency must never gain an endpoint just to pass discovery.
      const listed = listing.datasets?.find((item) => item.name === dataset.name);
      if (!listed || listed.description !== dataset.description) {
        issues.push({
          path: `$.datasets[${index}]`,
          message: `"${dataset.name}" would not be listed to MCP clients with its description.`,
        });
      }
    });
  } catch {
    issues.push({ path: "$", message: "MCP clients could not list this data model." });
  }
  return { gate: "discovery", ok: issues.length === 0, issues };
}

const blocked = (gate: GateResult["gate"]): GateResult => ({
  gate,
  ok: false,
  issues: [{ path: "$", message: "Fix the earlier checks first." }],
});

/**
 * Gate 3 again, for the business profile the release will carry: Core's
 * business-context rules (e.g. a glossary term defined twice) as a copy issue
 * the member can fix, rather than a failed publish.
 */
function contextCopyGate(copy: GateResult, error: ProtocolBusinessContextError): GateResult {
  return {
    ...copy,
    ok: false,
    issues: [
      ...copy.issues,
      {
        path: `$.businessProfile${error.path === "$" ? "" : error.path.slice(1)}`,
        message: "Review this business context before publishing.",
      },
    ],
  };
}

/** All five gates. Gate 4 needs gates 1–2, gate 5 needs gate 1. */
export async function publishGates(
  target: ProvisionedDeploymentTarget,
  contract: ProtocolDeploymentContractAnyVersion,
  schema: DiscoveredSchema,
  userId: string,
  resolutions: readonly OnboardingResolution[] = [],
  options: {
    /** Reruns every measure check even when stored ones still stand ("Check again"). */
    readonly fresh?: boolean;
    /** The draft's profile, published with the release as its business context. */
    readonly businessProfile?: BusinessProfile;
  } = {},
): Promise<{ gates: GateResult[]; bundle: ChatBundle | null }> {
  const [protocol, references, copy] = staticGates(contract, schema, resolutions) as [
    GateResult,
    GateResult,
    GateResult,
  ];
  const runExecution = async (): Promise<GateResult> => {
    if (!protocol.ok) return blocked("execution");
    const creds = await getStoredClickHouseConnection(target.target);
    // Stored checks for this exact model and schema stand, unless a fresh run was asked for.
    const stored = options.fresh
      ? null
      : reusableMeasureChecks(schema.measureChecks, contract, schema);
    const checks = creds
      ? (stored ?? (await verifyMeasures(creds, queryClickHouse, schema, contract)))
      : undefined;
    if (!references.ok) return { ...blocked("execution"), measureChecks: checks };
    return creds
      ? gateExecution(creds, contract, checks)
      : {
          gate: "execution",
          ok: false,
          issues: [{ path: "$", message: "Connect ClickHouse first." }],
        };
  };
  if (!protocol.ok)
    return {
      gates: [protocol, references, copy, blocked("execution"), blocked("discovery")],
      bundle: null,
    };
  let bundle: ChatBundle;
  try {
    bundle = buildChatBundle(contract, target.target, options.businessProfile);
  } catch (error) {
    if (!(error instanceof ProtocolBusinessContextError)) throw error;
    return {
      gates: [
        protocol,
        references,
        contextCopyGate(copy, error),
        blocked("execution"),
        blocked("discovery"),
      ],
      bundle: null,
    };
  }
  const [execution, discovery] = await Promise.all([
    runExecution(),
    gateDiscovery(bundle.bundle.contract, bundle, userId),
  ]);
  return { gates: [protocol, references, copy, execution, discovery], bundle };
}
