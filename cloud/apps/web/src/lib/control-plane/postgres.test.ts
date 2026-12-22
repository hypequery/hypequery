import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  prepareProtocolDeploymentBundleManifest,
  prepareProtocolDeploymentContractAnyVersion,
  prepareProtocolDeploymentReleaseEnvelope,
} from "@hypequery/protocol";
import { CONTRACT_V3_FIXTURE } from "@/lib/contracts/contracts.fixtures";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { deploymentBundleFiles, deploymentBundles, deploymentReleases } from "@/db/schema";

const mocks = vi.hoisted(() => ({
  log: [] as string[],
  rows: new Map<unknown, unknown[]>(),
  releaseInserted: true,
  failOn: undefined as string | undefined,
  activate: vi.fn(),
  failed: vi.fn(),
  live: vi.fn(),
}));

// Records every write as "<verb> <table>" so ordering can be asserted, and
// serves selects from `mocks.rows` keyed by table.
vi.mock("@/db", async () => {
  const { getTableName } = await import("drizzle-orm");
  function chain(result: () => unknown) {
    const query: Record<string, unknown> = {};
    for (const method of ["from", "where", "limit", "set", "values", "onConflictDoNothing"]) {
      query[method] = () => query;
    }
    query.returning = () => query;
    query.then = (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) => {
      try {
        return Promise.resolve(result()).then(resolve, reject);
      } catch (error) {
        return Promise.reject(error).then(resolve, reject);
      }
    };
    return query;
  }
  function write(verb: string, table: Parameters<typeof getTableName>[0]) {
    const entry = `${verb} ${getTableName(table)}`;
    let values: unknown;
    const query = chain(() => {
      if (mocks.failOn === entry) throw new Error(`${entry} failed`);
      mocks.log.push(values === undefined ? entry : `${entry} ${JSON.stringify(values)}`);
      return getTableName(table) === "deployment_release" && verb === "insert"
        ? mocks.releaseInserted
          ? [{ identity: "inserted" }]
          : []
        : [];
    });
    const set = query.set as () => unknown;
    query.set = (next: Record<string, unknown>) => {
      values = "managedBy" in next ? { managedBy: next.managedBy } : Object.keys(next);
      return set();
    };
    const insertValues = query.values as () => unknown;
    query.values = (next: Record<string, unknown>) => {
      if ("source" in next) values = { source: next.source };
      return insertValues();
    };
    return query;
  }
  let selected: unknown;
  return {
    db: {
      select: () => {
        const query = chain(() => mocks.rows.get(selected) ?? []);
        query.from = (table: unknown) => {
          selected = table;
          return query;
        };
        return query;
      },
      insert: (table: Parameters<typeof getTableName>[0]) => write("insert", table),
      update: (table: Parameters<typeof getTableName>[0]) => write("update", table),
    },
  };
});
vi.mock("./authoring", () => ({
  claimProjectAuthoringSource: vi.fn().mockResolvedValue(undefined),
  assertCloudMayPublish: vi.fn().mockResolvedValue(undefined),
  withDirectDeployment: (callback: () => unknown) => callback(),
  isDirectDeployment: () => false,
}));
vi.mock("./access", () => ({ resolveDeploymentTargetAccess: vi.fn() }));
vi.mock("./deployment-guard-store", () => ({
  enforceDeploymentSubmissionGuard: async () => {
    mocks.log.push("guard");
  },
}));
vi.mock("./auto-activation", () => ({ activateAcceptedRelease: mocks.activate }));
vi.mock("@/lib/control-plane/deployment-operations", () => ({
  markDeploymentOperationActivating: vi.fn(),
  markDeploymentOperationFailed: mocks.failed,
  markDeploymentOperationLive: mocks.live,
  markDeploymentOperationValidating: vi.fn(),
}));

import { resolveDeploymentTargetAccess } from "./access";
import {
  postgresDeploymentActivationRegistry,
  postgresDeploymentSubmissionStore,
  storeAndActivateRelease,
} from "./postgres";

const target = { project: "acme:analytics", environment: "production" };

function sha256(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

const EMPTY_CONTRACT_V2 = { kind: "hypequery-deployment", version: 2, datasets: [] };

/** A minimal two-file bundle, the shape a chat publish stores. */
function bundle(input: unknown = EMPTY_CONTRACT_V2) {
  const contract = prepareProtocolDeploymentContractAnyVersion(input);
  const deploymentBytes = Buffer.from(`${contract.canonical}\n`);
  const manifest = prepareProtocolDeploymentBundleManifest({
    kind: "hypequery-deployment-bundle",
    version: 1,
    deployment: {
      path: "deployment.json",
      sha256: sha256(deploymentBytes),
      byteLength: deploymentBytes.byteLength,
      identity: contract.identity,
    },
    artifacts: [],
  });
  const manifestBytes = Buffer.from(`${manifest.canonical}\n`);
  const files = [
    { path: "bundle.json", bytes: manifestBytes },
    { path: "deployment.json", bytes: deploymentBytes },
  ].map(({ path, bytes }) => ({
    path,
    sha256: sha256(bytes),
    byteLength: bytes.byteLength,
    contentsBase64: bytes.toString("base64"),
  }));
  const release = prepareProtocolDeploymentReleaseEnvelope({
    kind: "hypequery-deployment-release",
    version: 1,
    bundleIdentity: manifest.identity,
    target,
  });
  mocks.rows.set(deploymentBundles, [
    { identity: manifest.identity, manifest: manifest.manifest, contract: contract.contract },
  ]);
  mocks.rows.set(deploymentBundleFiles, files);
  mocks.rows.set(deploymentReleases, [
    {
      identity: release.identity,
      bundleIdentity: manifest.identity,
      projectId: "env-1",
      canonical: release.canonical,
    },
  ]);
  return {
    access: { projectId: "env-1", organizationId: "org-1" },
    principal: { kind: "session" as const, userId: "user-1" },
    releaseIdentity: release.identity,
    releaseCanonical: release.canonical,
    release: release.release,
    bundle: {
      identity: manifest.identity,
      manifest: manifest.manifest,
      contract: contract.contract,
    },
    files,
    deploymentBytes,
  };
}

describe("storeAndActivateRelease", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mocks.log.length = 0;
    mocks.rows.clear();
    mocks.releaseInserted = true;
    mocks.failOn = undefined;
    mocks.activate.mockReset().mockImplementation(async () => {
      mocks.log.push("activate");
    });
    mocks.failed.mockReset().mockResolvedValue(undefined);
    mocks.live.mockReset().mockImplementation(async () => {
      mocks.log.push("live");
    });
  });

  it("stores then activates a release without touching the project or chat draft", async () => {
    const input = bundle();

    await expect(storeAndActivateRelease({ ...input, source: "code" })).resolves.toBe("accepted");

    expect(mocks.log).toEqual([
      "guard",
      "insert deployment_bundle",
      "insert deployment_bundle_file",
      "insert deployment_bundle_file",
      'insert deployment_release {"source":"code"}',
      "activate",
      "live",
    ]);
  });

  it("does not activate a release that is already live", async () => {
    const input = bundle();
    mocks.releaseInserted = false;
    vi.spyOn(postgresDeploymentActivationRegistry, "current").mockResolvedValue({
      releaseIdentity: input.releaseIdentity,
    } as never);

    await expect(storeAndActivateRelease({ ...input, source: "code" })).resolves.toBe(
      "already-exists",
    );

    expect(mocks.activate).not.toHaveBeenCalled();
    expect(mocks.log.slice(-1)).toEqual(["live"]);
  });

  it("marks an activation failure as stored but not live", async () => {
    const input = bundle();
    mocks.activate.mockRejectedValue(new Error("conflict"));

    await expect(storeAndActivateRelease({ ...input, source: "chat" })).rejects.toThrow("conflict");

    expect(mocks.failed).toHaveBeenCalledWith(
      input.releaseIdentity,
      {
        code: "HQ_DEPLOYMENT_ACTIVATION_FAILED",
        message: "The release was stored but could not be made live.",
      },
      undefined,
    );
  });

  it("fails only the attempt it owns, and nothing when another submission owns the row", async () => {
    const input = bundle();
    mocks.activate.mockRejectedValue(new Error("conflict"));

    await expect(
      storeAndActivateRelease({ ...input, source: "code", operationAttempt: 2 }),
    ).rejects.toThrow("conflict");
    expect(mocks.failed).toHaveBeenCalledWith(input.releaseIdentity, expect.anything(), 2);

    mocks.failed.mockClear();
    await expect(
      storeAndActivateRelease({ ...input, source: "code", operationAttempt: null }),
    ).rejects.toThrow("conflict");
    expect(mocks.failed).not.toHaveBeenCalled();
  });

  it("reports success when activation committed but recording it live failed", async () => {
    const input = bundle();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.live.mockRejectedValue(new Error("operation write failed"));

    await expect(storeAndActivateRelease({ ...input, source: "code" })).resolves.toBe("accepted");

    expect(mocks.activate).toHaveBeenCalledOnce();
    expect(mocks.failed).not.toHaveBeenCalled();
  });
});

describe("deployment intake", () => {
  let directory: string;

  beforeEach(async () => {
    mocks.log.length = 0;
    mocks.rows.clear();
    mocks.releaseInserted = true;
    mocks.failOn = undefined;
    mocks.activate.mockReset().mockImplementation(async () => {
      mocks.log.push("activate");
    });
    mocks.live.mockReset().mockResolvedValue(undefined);
    vi.mocked(resolveDeploymentTargetAccess).mockResolvedValue({
      projectId: "env-1",
      organizationId: "org-1",
    } as never);
    directory = await mkdtemp(path.join(tmpdir(), "hq-intake-"));
    return () => rm(directory, { recursive: true, force: true });
  });

  async function submit(contract: unknown) {
    const input = bundle(contract);
    await writeFile(path.join(directory, "deployment.json"), input.deploymentBytes);
    return postgresDeploymentSubmissionStore.accept({
      principal: input.principal,
      release: input.release,
      releaseIdentity: input.releaseIdentity,
      releaseCanonical: input.releaseCanonical,
      bundle: { ...input.bundle, directory },
    } as never);
  }

  it("accepts and stores a contract 3 bundle exactly as received", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(submit(CONTRACT_V3_FIXTURE)).resolves.toBe("accepted");
    expect(mocks.log).toContain("insert deployment_bundle");
    expect(mocks.log).toContain("activate");
    const [stored] = mocks.rows.get(deploymentBundles) as { contract: { version: number } }[];
    expect(stored!.contract.version).toBe(3);
  });

  it("still accepts a contract 2 bundle", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(submit(EMPTY_CONTRACT_V2)).resolves.toBe("accepted");
    expect(mocks.log).toContain("activate");
  });
});
