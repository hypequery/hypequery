import { z } from "zod";

import { SLUG_PATTERN } from "@/lib/organizations/slug";
import { defineOperation } from "./define";
import { OperationError } from "./errors";

const projectSummary = z.object({
  name: z.string(),
  slug: z.string(),
  live: z.boolean().describe("False until a release is live."),
});

export const projectsList = defineOperation({
  name: "projects.list",
  summary: "List the projects in your organisation.",
  scope: "organization",
  capability: "workspace:view",
  destructive: false,
  http: { method: "GET", path: "/projects" },
  input: z.object({}),
  output: z.object({ projects: z.array(projectSummary) }),
  errors: [],
  handler: async ({ actor }) => {
    const { listProjects } = await import("@/lib/projects/project-target");
    return {
      projects: (await listProjects(actor.organizationId)).map(({ name, slug, live }) => ({
        name,
        slug,
        live,
      })),
    };
  },
});

export const projectsGet = defineOperation({
  name: "projects.get",
  summary: "Show one project and whether a release is live.",
  scope: "project",
  capability: "workspace:view",
  destructive: false,
  http: { method: "GET", path: "/projects/{project}" },
  input: z.object({ project: z.string() }),
  output: projectSummary.extend({
    currentRevision: z.string().nullable().describe("The live revision, or null."),
  }),
  errors: [],
  handler: async ({ project }) => ({
    name: project.project.name,
    slug: project.project.slug,
    live: project.project.currentRevision !== null,
    currentRevision: project.project.currentRevision,
  }),
});

const urlEntry = z.object({ url: z.string() });
const mcpServerEntry = urlEntry.extend({ label: z.string(), summary: z.string() });

export const projectsConnectInfo = defineOperation({
  name: "projects.connectInfo",
  summary:
    "Where the project is served: the MCP URLs, the REST base and dataset URLs, and the client contract.",
  scope: "project",
  capability: "workspace:view",
  destructive: false,
  http: { method: "GET", path: "/projects/{project}/connect-info" },
  input: z.object({ project: z.string() }),
  output: z.object({
    live: z.boolean(),
    mcp: urlEntry.describe("The customers' MCP URL. mcpServers names every MCP URL."),
    mcpServers: z
      .object({
        member: mcpServerEntry.describe("Any member, every project, with OAuth."),
        project: mcpServerEntry.describe("This project, with an mcp:invoke key."),
        customers: mcpServerEntry.describe("The customer's own users."),
      })
      .describe("Every MCP URL, as Connect shows them."),
    rest: z.object({
      baseUrl: z.string(),
      datasets: z.array(z.object({ name: z.string(), method: z.literal("POST"), url: z.string() })),
    }),
    registry: urlEntry,
    clientContract: urlEntry,
  }),
  errors: [],
  handler: async ({ project, origin, actor }) => {
    const [{ readMemberContract }, { createHostedEndpoints }] = await Promise.all([
      import("@/lib/control-plane/member-contract"),
      import("@/lib/endpoints/hosted-endpoints"),
    ]);
    const active = await readMemberContract(
      { projectId: project.project.id, userId: actor.userId },
      project.target,
    );
    const endpoints = createHostedEndpoints({
      origin,
      endpointSlug: project.project.endpointSlug,
      target: project.target,
      deployment: active?.deployment,
    });
    return {
      live: endpoints.active,
      mcp: endpoints.mcp,
      mcpServers: endpoints.mcpServers,
      rest: { baseUrl: endpoints.rest.baseUrl, datasets: [...endpoints.rest.datasets] },
      registry: endpoints.registry,
      clientContract: endpoints.clientContract,
    };
  },
});

export const projectSlug = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(SLUG_PATTERN)
  .describe("Lowercase letters, digits and hyphens; part of every URL, so it never changes.");

export const projectsCreate = defineOperation({
  name: "projects.create",
  summary: "Create a project: one ClickHouse connection, one live data model, its own URLs.",
  scope: "organization",
  capability: "project:create",
  destructive: false,
  http: { method: "POST", path: "/projects" },
  input: z.object({ name: z.string().trim().min(1).max(80), slug: projectSlug }),
  output: projectSummary,
  errors: ["PROJECT_EXISTS", "PLAN_PROJECT_LIMIT"],
  handler: async ({ actor }, input) => {
    const [{ resolveProjectTarget }, { provisionDeploymentTarget }, { PlanLimitError }] =
      await Promise.all([
        import("@/lib/projects/project-target"),
        import("@/lib/projects/provisioning"),
        import("@/lib/billing/plan-limits"),
      ]);
    if ((await resolveProjectTarget(actor.organizationId, input.slug)).status !== "not-found") {
      throw new OperationError("PROJECT_EXISTS", `A project "${input.slug}" already exists.`);
    }
    // The plan's projects: `HQ_CLOUD_PLAN_PROJECT_LIMIT` elsewhere, the same docs page.
    const target = await provisionDeploymentTarget(
      { id: actor.organizationId, slug: actor.organizationSlug },
      { project: { name: input.name, slug: input.slug } },
    ).catch((error: unknown) => {
      if (error instanceof PlanLimitError)
        throw new OperationError("PLAN_PROJECT_LIMIT", error.refusal.message);
      throw error;
    });
    return { name: target.project.name, slug: target.project.slug, live: false };
  },
});

export const projectsRename = defineOperation({
  name: "projects.rename",
  summary: "Change a project's display name; its slug and URLs stay the same.",
  scope: "project",
  capability: "project:create",
  destructive: false,
  http: { method: "PATCH", path: "/projects/{project}" },
  input: z.object({ project: z.string(), name: z.string().trim().min(1).max(80) }),
  output: projectSummary,
  errors: [],
  handler: async ({ actor, project }, input) => {
    const { renameProject } = await import("@/lib/projects/project-target");
    await renameProject(actor.organizationId, project.project.id, input.name);
    return {
      name: input.name,
      slug: project.project.slug,
      live: project.project.currentRevision !== null,
    };
  },
});
