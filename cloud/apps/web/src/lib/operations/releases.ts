import { DeploymentActivationError } from "@hypequery/deployment";
import { z } from "zod";

import { defineOperation } from "./define";
import { OperationError } from "./errors";
import { record, sha256Hex as revision } from "./utils/shapes";

// Services load when an operation runs, so reading the registry (the spec, the
// connector's tool list) never needs a database.
const versions = () => import("@/lib/deployments/version-service");

const versionLabel = z
  .string()
  .regex(/^v[1-9][0-9]*$/)
  .describe("A version label, e.g. v12.");

const versionSummary = z.object({
  label: z.string(),
  number: z.number().int(),
  releaseIdentity: z.string(),
  publishedAt: z.string(),
  draftName: z.string().nullable().optional(),
  createdByUserId: z.string(),
});

/** Core refused the activation (a guard, a restored release); the message says why. */
export function activationRefused(error: unknown): never {
  if (error instanceof DeploymentActivationError) {
    throw new OperationError("RELEASE_CHANGE_REFUSED", error.message);
  }
  throw error;
}

export const releasesStatus = defineOperation({
  name: "releases.status",
  summary: "Show what is live: the current version and revision.",
  scope: "project",
  capability: "workspace:view",
  destructive: false,
  http: { method: "GET", path: "/projects/{project}/releases/live" },
  input: z.object({ project: z.string() }),
  output: z.object({
    live: z.boolean(),
    currentVersion: z.string().nullable(),
    currentRevision: z
      .string()
      .nullable()
      .describe("Pass as expectedRevision to roll back or publish."),
  }),
  errors: [],
  handler: async ({ project }) => {
    const { getCurrentPublishedVersion } = await import("@/lib/deployments/versions");
    const current = await getCurrentPublishedVersion(project.project.id);
    return { live: current.currentRevision !== null, ...current };
  },
});

export const releasesList = defineOperation({
  name: "releases.list",
  summary: "List published versions, newest first.",
  scope: "project",
  capability: "workspace:view",
  destructive: false,
  http: { method: "GET", path: "/projects/{project}/releases" },
  input: z.object({
    project: z.string(),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    before: z.coerce.number().int().positive().optional().describe("From a previous nextBefore."),
  }),
  output: z.object({
    versions: z.array(versionSummary),
    nextBefore: z.number().int().nullable(),
    currentVersion: z.string().nullable(),
    currentRevision: z.string().nullable(),
  }),
  errors: [],
  handler: async ({ project }, input) =>
    (await versions()).listProjectVersions(project, input.limit, input.before),
});

export const releasesGet = defineOperation({
  name: "releases.get",
  summary: "Show one published version and its data model.",
  scope: "project",
  capability: "workspace:view",
  destructive: false,
  http: { method: "GET", path: "/projects/{project}/releases/{version}" },
  input: z.object({ project: z.string(), version: versionLabel }),
  output: z.object({
    version: versionSummary,
    contract: record.describe("The version's deployment contract."),
  }),
  errors: ["VERSION_NOT_FOUND"],
  handler: async ({ project }, input) => {
    const result = await (await versions()).readProjectVersion(project, input.version);
    if (result.status === "not-found") {
      throw new OperationError("VERSION_NOT_FOUND", `There is no ${input.version}.`);
    }
    if (result.status === "unavailable") {
      throw new OperationError("INTERNAL", `${input.version}'s data model can't be read.`);
    }
    return {
      version: result.version,
      contract: result.contract as unknown as Record<string, unknown>,
    };
  },
});

export const releasesRollback = defineOperation({
  name: "releases.rollback",
  summary:
    "Make an earlier published version live again. The project's owner follows it: rolling back to a version built in hypequery makes the model editable in hypequery again, and to one deployed from code makes it managed in code.",
  scope: "project",
  capability: "deployment:publish",
  destructive: true,
  http: { method: "POST", path: "/projects/{project}/releases/{version}/rollback" },
  input: z.object({
    project: z.string(),
    version: versionLabel,
    expectedRevision: revision.describe("The live revision from releases.status."),
  }),
  output: z.object({ status: z.enum(["activated", "already-active"]), version: z.string() }),
  errors: ["VERSION_NOT_FOUND", "RELEASE_MOVED", "RELEASE_CHANGE_REFUSED"],
  handler: async ({ project, actor }, input) => {
    const { findProjectVersion, rollbackProjectVersion } = await versions();
    const version = await findProjectVersion(project, input.version);
    if (!version) throw new OperationError("VERSION_NOT_FOUND", `There is no ${input.version}.`);
    const result = await rollbackProjectVersion({
      target: project,
      userId: actor.userId,
      version,
      expectedRevision: input.expectedRevision,
    }).catch(activationRefused);
    if (result.status === "conflict") {
      throw new OperationError("RELEASE_MOVED", "Something else was published since you looked.");
    }
    return { status: result.status, version: version.label };
  },
});
