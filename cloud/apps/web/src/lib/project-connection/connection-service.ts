import { userActor } from "@/lib/audit/events";
import { recordAuditEvent } from "@/lib/audit/store";
import { recordOnboardingEvent } from "@/lib/onboarding/store";
import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";
import { refreshUndraftedSchemas } from "@/lib/semantic-draft/draft/store";
import { readonlyAccessReport } from "@hypequery/onboard-engine/access-profile";
import { checkConnectionCapabilities } from "@hypequery/onboard-engine/connection-capabilities";
import {
  allowedDatabases,
  type ClickHouseConnectionInput,
} from "@hypequery/onboard-engine/connection-input";
import {
  CLICKHOUSE_STOP_MARGIN_SECONDS,
  DEFAULT_MAX_QUERY_SECONDS,
} from "@hypequery-app/execution-contract";
import {
  deleteCustomerConnection,
  getClickHouseConnection,
  getStoredClickHouseConnection,
  saveClickHouseConnection,
  saveClickHouseDatabases,
  saveMaxQuerySeconds,
} from "../clickhouse/connection-store";
import { forgetConnectionMaxQuerySeconds } from "../execution/query-time-limit";
import {
  databaseSelectionError,
  listClickHouseDatabases,
  type DatabaseListing,
} from "@hypequery/onboard-engine/databases";
import {
  ClickHouseConnectionError,
  queryClickHouse,
  testClickHouseConnection,
} from "../clickhouse/test-connection";

/**
 * A project's ClickHouse connection, for every caller: the dashboard's routes
 * today, and the operation registry, CLI and connector next. The
 * caller has already authorized the member; these functions take the project
 * explicitly and never read a selection cookie.
 */
export type ProjectConnection = NonNullable<Awaited<ReturnType<typeof getClickHouseConnection>>>;

type ProjectScope = {
  readonly organizationId: string;
  readonly userId: string;
  readonly target: ProvisionedDeploymentTarget;
};

export type ConnectionSaveOutcome =
  | { readonly status: "saved"; readonly connection: ProjectConnection }
  | { readonly status: "invalid-databases"; readonly message: string }
  | { readonly status: "default-database-locked"; readonly message: string }
  | { readonly status: "upload-connection"; readonly message: string }
  | {
      readonly status: "connection-failed";
      readonly message: string;
      /** Unreachable, refused the user, or failed the test query. */
      readonly kind: ClickHouseConnectionError["kind"];
    };

export function readProjectConnection(
  organizationId: string,
  target: ProvisionedDeploymentTarget,
): Promise<ProjectConnection | null> {
  return getClickHouseConnection(organizationId, target.project.id);
}

/**
 * Tests the connection before saving it. Once a release is live the default
 * database stays (decision 0018: bare sources read it), so only databases can
 * be added.
 */
export async function saveProjectConnection(
  scope: ProjectScope,
  input: ClickHouseConnectionInput,
  /** The member confirmed replacing the project's uploaded files with this connection. */
  { switchFromUpload = false }: { switchFromUpload?: boolean } = {},
): Promise<ConnectionSaveOutcome> {
  const selectionError = databaseSelectionError(allowedDatabases(input));
  if (selectionError) return { status: "invalid-databases", message: selectionError };

  const existing = await readProjectConnection(scope.organizationId, scope.target);
  // Decision 0023: replacing uploaded files is an explicit, confirmed switch.
  // The uploaded tables are kept until their files are deleted.
  const switching = existing?.origin === "upload";
  if (switching && !switchFromUpload) {
    return {
      status: "upload-connection",
      message:
        "This project reads uploaded files. Confirm the switch to connect your own ClickHouse.",
    };
  }
  if (scope.target.project.currentRevision) {
    if (existing && existing.database !== input.database) {
      return {
        status: "default-database-locked",
        message: `The default database can't change while a release is live: its datasets read ${existing.database}. Add databases instead.`,
      };
    }
  }

  try {
    await testClickHouseConnection(input);
  } catch (error) {
    if (error instanceof ClickHouseConnectionError) {
      return { status: "connection-failed", message: error.message, kind: error.kind };
    }
    throw error;
  }

  const connection = await saveClickHouseConnection(
    scope.organizationId,
    scope.target.project.id,
    input,
  );
  await recordAuditEvent({
    organizationId: scope.organizationId,
    projectId: scope.target.project.id,
    actor: userActor(scope.userId),
    action: "connection.saved",
    targetType: "clickhouse_connection",
    targetId: scope.target.project.slug,
    metadata: {
      host: input.host,
      database: input.database,
      databases: allowedDatabases(input),
      username: input.username,
    },
  });
  if (switching)
    await recordAuditEvent({
      organizationId: scope.organizationId,
      projectId: scope.target.project.id,
      actor: userActor(scope.userId),
      action: "connection.switched",
      targetType: "clickhouse_connection",
      targetId: scope.target.project.slug,
      metadata: { from: "upload", to: "customer" },
    });
  await recordOnboardingEvent(scope.organizationId, { step: "clickhouse", event: "completed" });
  // Setup reads the schema stored with the draft; a new database must replace it.
  await refreshUndraftedSchemas(scope.target, scope.userId).catch(() => 0);
  return { status: "saved", connection };
}

/**
 * A confirmed switch from the project's own ClickHouse to uploaded files: its
 * connection goes, and the first file provisions the upload store (decision
 * 0023). A live release reads that ClickHouse, so it can't switch.
 */
export async function switchProjectToUploads(
  scope: ProjectScope,
): Promise<
  { readonly status: "switched" } | { readonly status: "switch-locked"; readonly message: string }
> {
  const existing = await readProjectConnection(scope.organizationId, scope.target);
  if (!existing || existing.origin === "upload") return { status: "switched" };
  if (scope.target.project.currentRevision)
    return {
      status: "switch-locked",
      message: "A live release reads this ClickHouse. Create a new project to upload files.",
    };
  await deleteCustomerConnection(scope.target.project.id);
  await recordAuditEvent({
    organizationId: scope.organizationId,
    projectId: scope.target.project.id,
    actor: userActor(scope.userId),
    action: "connection.switched",
    targetType: "clickhouse_connection",
    targetId: scope.target.project.slug,
    metadata: { from: "customer", to: "upload", host: existing.host },
  });
  return { status: "switched" };
}

export type QueryTimeSaveOutcome =
  | { readonly status: "saved"; readonly maxQuerySeconds: number | null }
  | { readonly status: "no-connection"; readonly message: string }
  | { readonly status: "profile-limit"; readonly message: string };

/**
 * How long one query may run on the project's own ClickHouse (30 to
 * 300 seconds; null for the default 30). The executor then sets
 * `max_execution_time` a few seconds inside it and waits that long.
 *
 * A longer limit is refused while the ClickHouse user's profile stops
 * queries sooner: the app's recommended profile caps `max_execution_time` with
 * `MAX`, so sending a higher value would fail every query (code 452), and a
 * `readonly = 1` user can't be sent one at all. When the connection can't be
 * reached the setting is saved; it only applies once queries reach it.
 */
export async function saveProjectQueryTime(
  scope: ProjectScope,
  seconds: number | null,
): Promise<QueryTimeSaveOutcome> {
  const existing = await readProjectConnection(scope.organizationId, scope.target);
  if (!existing || existing.origin === "upload") {
    return {
      status: "no-connection",
      message: "Connect your own ClickHouse first. Uploaded files keep the default query time.",
    };
  }
  const clickHouseSeconds = (seconds ?? DEFAULT_MAX_QUERY_SECONDS) - CLICKHOUSE_STOP_MARGIN_SECONDS;
  if (seconds !== null && seconds > DEFAULT_MAX_QUERY_SECONDS) {
    const credentials = await getStoredClickHouseConnection(scope.target.target);
    const profile = credentials
      ? await testClickHouseConnection(credentials).catch((error: unknown) => {
          if (error instanceof ClickHouseConnectionError) return null;
          throw error;
        })
      : null;
    if (profile && profile.maxExecutionTime > 0 && profile.maxExecutionTime < clickHouseSeconds) {
      return {
        status: "profile-limit",
        message: `Your ClickHouse user's profile stops queries after ${profile.maxExecutionTime} seconds, and may not let hypequery raise it. Set max_execution_time to at least ${clickHouseSeconds} in the profile (MAX too, if it has one), then save again.`,
      };
    }
  }
  const saved = await saveMaxQuerySeconds(scope.target.project.id, seconds);
  if (!saved) {
    return {
      status: "no-connection",
      message: "Connect your own ClickHouse first. Uploaded files keep the default query time.",
    };
  }
  forgetConnectionMaxQuerySeconds(scope.target.project.id);
  if (saved.previous !== seconds) {
    await recordAuditEvent({
      organizationId: scope.organizationId,
      projectId: scope.target.project.id,
      actor: userActor(scope.userId),
      action: "connection.query_time_changed",
      targetType: "clickhouse_connection",
      targetId: scope.target.project.slug,
      metadata: { from: saved.previous ?? "default", to: seconds ?? "default" },
    });
  }
  return { status: "saved", maxQuerySeconds: seconds };
}

export type ConnectionTestOutcome =
  | { readonly status: "not-saved" }
  | { readonly status: "failed"; readonly error: ClickHouseConnectionError }
  | {
      readonly status: "ok";
      readonly access: ReturnType<typeof readonlyAccessReport> & {
        readonly capabilities: Awaited<ReturnType<typeof checkConnectionCapabilities>>;
      };
    };

/**
 * Re-checks the saved connection with its stored credential: reachable, the
 * user accepted, and what the app relies on granted. Only the verdict leaves
 * the server, never the password.
 */
export async function testProjectConnection(
  target: ProvisionedDeploymentTarget,
): Promise<ConnectionTestOutcome> {
  const credentials = await getStoredClickHouseConnection(target.target);
  if (!credentials) return { status: "not-saved" };
  try {
    const profile = await testClickHouseConnection(credentials);
    return {
      status: "ok",
      access: {
        ...readonlyAccessReport(profile, credentials.username),
        capabilities: await checkConnectionCapabilities(credentials, queryClickHouse, profile),
      },
    };
  } catch (error) {
    if (error instanceof ClickHouseConnectionError) return { status: "failed", error };
    throw error;
  }
}

/**
 * The databases the saved connection's user can see, read with its stored
 * credential, so changing databases doesn't ask for the password again.
 */
export async function listProjectDatabases(
  target: ProvisionedDeploymentTarget,
): Promise<
  | { readonly status: "not-saved" }
  | { readonly status: "failed"; readonly error: ClickHouseConnectionError }
  | { readonly status: "ok"; readonly listing: DatabaseListing }
> {
  const credentials = await getStoredClickHouseConnection(target.target);
  if (!credentials) return { status: "not-saved" };
  try {
    return { status: "ok", listing: await listClickHouseDatabases(credentials, queryClickHouse) };
  } catch (error) {
    if (error instanceof ClickHouseConnectionError) return { status: "failed", error };
    throw error;
  }
}

/**
 * Changes which databases the saved connection reads, with its stored
 * credential: the same rules as saving a connection (a valid selection, and
 * the default kept while a release is live), checked against ClickHouse
 * before it is saved.
 */
export async function saveProjectDatabases(
  scope: ProjectScope,
  selection: { readonly database: string; readonly databases: readonly string[] },
): Promise<ConnectionSaveOutcome | { readonly status: "not-saved" }> {
  const chosen = { database: selection.database, databases: [...selection.databases] };
  const selectionError = databaseSelectionError(allowedDatabases(chosen));
  if (selectionError) return { status: "invalid-databases", message: selectionError };
  const credentials = await getStoredClickHouseConnection(scope.target.target);
  if (!credentials) return { status: "not-saved" };
  if (scope.target.project.currentRevision && credentials.database !== chosen.database)
    return {
      status: "default-database-locked",
      message: `The default database can't change while a release is live: its datasets read ${credentials.database}. Add databases instead.`,
    };
  try {
    await testClickHouseConnection({
      ...credentials,
      ...chosen,
      databases: allowedDatabases(chosen),
    });
  } catch (error) {
    if (error instanceof ClickHouseConnectionError)
      return { status: "connection-failed", message: error.message, kind: error.kind };
    throw error;
  }
  const connection = await saveClickHouseDatabases(
    scope.organizationId,
    scope.target.project.id,
    chosen,
  );
  if (!connection) return { status: "not-saved" };
  await recordAuditEvent({
    organizationId: scope.organizationId,
    projectId: scope.target.project.id,
    actor: userActor(scope.userId),
    action: "connection.saved",
    targetType: "clickhouse_connection",
    targetId: scope.target.project.slug,
    metadata: {
      host: credentials.host,
      database: chosen.database,
      databases: allowedDatabases(chosen),
      username: credentials.username,
    },
  });
  // Setup reads the schema stored with the draft; a new database must replace it.
  await refreshUndraftedSchemas(scope.target, scope.userId).catch(() => 0);
  return { status: "saved", connection };
}
