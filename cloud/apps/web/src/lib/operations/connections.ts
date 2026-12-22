import { z } from "zod";

import { clickHouseConnectionSchema } from "@hypequery/onboard-engine/connection-input";
import type { ClickHouseConnectionError } from "@/lib/clickhouse/test-connection";
import { defineOperation } from "./define";
import { OperationError } from "./errors";
import { record } from "./utils/shapes";

// Services load when an operation runs, so reading the registry needs no database.
const connections = () => import("@/lib/project-connection/connection-service");

const connectionView = z.object({
  host: z.string(),
  database: z.string().describe("The default database: bare dataset sources read it."),
  databases: z.array(z.string()).optional(),
  username: z.string(),
  verifiedAt: z.coerce.string().nullable().optional(),
});

/** A ClickHouse refusal as the code that says what to do next. */
function connectionFailure(kind: ClickHouseConnectionError["kind"], message: string): never {
  const code =
    kind === "access"
      ? "CONNECTION_AUTH_FAILED"
      : kind === "query"
        ? "CONNECTION_QUERY_FAILED"
        : "CONNECTION_UNREACHABLE";
  throw new OperationError(code, message);
}

export const connectionsGet = defineOperation({
  name: "connections.get",
  summary: "Show the project's ClickHouse connection (never the password).",
  scope: "project",
  capability: "workspace:view",
  destructive: false,
  http: { method: "GET", path: "/projects/{project}/connection" },
  input: z.object({ project: z.string() }),
  output: z.object({ connection: connectionView.nullable() }),
  errors: [],
  handler: async ({ actor, project }) => ({
    connection: await (await connections()).readProjectConnection(actor.organizationId, project),
  }),
});

export const connectionsSave = defineOperation({
  name: "connections.save",
  summary:
    "Test and save the project's ClickHouse connection; once a release is live, databases can only be added.",
  scope: "project",
  capability: "connection:manage",
  destructive: false,
  http: { method: "POST", path: "/projects/{project}/connection" },
  // A database password never passes through a model: people enter it in the
  // dashboard or the CLI (decision 0019 §3).
  surfaces: { connector: false },
  input: clickHouseConnectionSchema.extend({ project: z.string() }),
  output: z.object({ connection: connectionView }),
  errors: [
    "CONNECTION_AUTH_FAILED",
    "CONNECTION_UNREACHABLE",
    "CONNECTION_QUERY_FAILED",
    "CONNECTION_DATABASE_LOCKED",
  ],
  handler: async ({ actor, project }, input) => {
    // The slug addressed the project; only the connection fields are saved.
    const details = {
      host: input.host,
      database: input.database,
      ...(input.databases === undefined ? {} : { databases: input.databases }),
      username: input.username,
      password: input.password,
    };
    const outcome = await (
      await connections()
    ).saveProjectConnection(
      { organizationId: actor.organizationId, userId: actor.userId, target: project },
      details,
    );
    switch (outcome.status) {
      case "saved":
        return { connection: outcome.connection };
      case "invalid-databases":
        throw new OperationError("INVALID_INPUT", outcome.message, [
          { path: "databases", message: outcome.message },
        ]);
      case "default-database-locked":
      case "upload-connection":
        throw new OperationError("CONNECTION_DATABASE_LOCKED", outcome.message);
      case "connection-failed":
        return connectionFailure(outcome.kind, outcome.message);
    }
  },
});

export const connectionsLink = defineOperation({
  name: "connections.link",
  summary:
    "Get a one-time link for the user to enter the project's ClickHouse connection in the dashboard, so the password never passes through chat. It works for the user who asked, signed in, once, for 15 minutes; then check it with connections.test.",
  scope: "project",
  capability: "connection:manage",
  destructive: false,
  http: { method: "POST", path: "/projects/{project}/connection/link" },
  input: z.object({ project: z.string() }),
  output: z.object({
    url: z.string().describe("Give this to the user to open; never ask for the password instead."),
    expiresAt: z.string(),
  }),
  errors: [],
  handler: async ({ actor, project, origin }) => {
    const { createConnectionLink } = await import("@/lib/clickhouse/connection-links");
    const link = await createConnectionLink({
      organizationId: actor.organizationId,
      projectId: project.project.id,
      userId: actor.userId,
    });
    return {
      url: new URL(`/connect/${link.token}`, origin).toString(),
      expiresAt: link.expiresAt.toISOString(),
    };
  },
});

export const connectionsTest = defineOperation({
  name: "connections.test",
  summary:
    "Check the saved connection now: reachable, the user accepted, and what hypequery needs granted.",
  scope: "project",
  capability: "workspace:view",
  destructive: false,
  http: { method: "POST", path: "/projects/{project}/connection/test" },
  input: z.object({ project: z.string() }),
  output: z.object({
    ok: z.literal(true),
    access: record,
  }),
  errors: [
    "CONNECTION_NOT_SAVED",
    "CONNECTION_AUTH_FAILED",
    "CONNECTION_UNREACHABLE",
    "CONNECTION_QUERY_FAILED",
  ],
  handler: async ({ project }) => {
    const outcome = await (await connections()).testProjectConnection(project);
    if (outcome.status === "not-saved") {
      throw new OperationError(
        "CONNECTION_NOT_SAVED",
        "This project has no ClickHouse connection.",
      );
    }
    if (outcome.status === "failed")
      return connectionFailure(outcome.error.kind, outcome.error.message);
    return { ok: true as const, access: outcome.access as unknown as Record<string, unknown> };
  },
});

const consentView = record;

export const connectionsQueryHistory = defineOperation({
  name: "connections.queryHistory",
  summary:
    "Show whether onboarding may read ClickHouse query history, and which accounts are technical.",
  scope: "project",
  capability: "workspace:view",
  destructive: false,
  http: { method: "GET", path: "/projects/{project}/connection/query-history" },
  input: z.object({ project: z.string() }),
  output: z.object({ consent: consentView, connected: z.boolean() }),
  errors: [],
  handler: async ({ actor, project }) => {
    const [{ getClickHouseConnection }, { readHistoryConsent }] = await Promise.all([
      import("@/lib/clickhouse/connection-store"),
      import("@/lib/clickhouse/query-history-store"),
    ]);
    const connection = await getClickHouseConnection(actor.organizationId, project.project.id);
    return {
      consent: (await readHistoryConsent(project.project.id, connection)) as Record<
        string,
        unknown
      >,
      connected: Boolean(connection),
    };
  },
});

export const connectionsSetQueryHistory = defineOperation({
  name: "connections.setQueryHistory",
  summary:
    "Allow or stop onboarding reading ClickHouse query history (shapes only, never literals).",
  scope: "project",
  capability: "connection:manage",
  destructive: false,
  http: { method: "PATCH", path: "/projects/{project}/connection/query-history" },
  input: z.object({
    project: z.string(),
    enabled: z.boolean(),
    expectedRevision: z
      .number()
      .int()
      .nonnegative()
      .describe("The consent revision from connections.queryHistory."),
    serviceAccounts: z
      .array(
        z
          .string()
          .regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
          .max(64),
      )
      .max(20)
      .default([]),
  }),
  output: z.object({ consent: consentView }),
  errors: ["CONNECTION_NOT_SAVED", "STALE_REVISION"],
  handler: async ({ actor, project }, input) => {
    const [{ getClickHouseConnection }, { saveHistoryConsent }, { SemanticDraftConflictError }] =
      await Promise.all([
        import("@/lib/clickhouse/connection-store"),
        import("@/lib/semantic-draft/evidence/query-history"),
        import("@/lib/semantic-draft/draft/store"),
      ]);
    const connection = await getClickHouseConnection(actor.organizationId, project.project.id);
    if (input.enabled && !connection) {
      throw new OperationError(
        "CONNECTION_NOT_SAVED",
        "Save a connection before enabling query history.",
      );
    }
    try {
      return {
        consent: (await saveHistoryConsent(
          project.project.id,
          actor.userId,
          connection,
          input.expectedRevision,
          input.enabled,
          [...new Set(input.serviceAccounts)],
        )) as unknown as Record<string, unknown>,
      };
    } catch (error) {
      if (error instanceof SemanticDraftConflictError) {
        throw new OperationError(
          "STALE_REVISION",
          "The setting or connection changed since you read it.",
        );
      }
      throw error;
    }
  },
});
