import { randomUUID } from "node:crypto";

import {
  CLICKHOUSE_ALLOWED_HOSTS,
  CLICKHOUSE_ALLOWED_IP_RANGES,
} from "@hypequery-app/execution-contract/network";
import { sql } from "drizzle-orm";

import { db } from "@/db";
import { parseServerEnvironment } from "@/lib/config/server-environment";
import { mailProvider } from "@/lib/mail/transport";
import { signInMethods } from "@/lib/sign-in/config";

import type { Activity, InstanceCounts, InstanceSettings, TelemetryStore } from "./telemetry";

type Environment = Readonly<Record<string, string | undefined>>;

const HOUR_MS = 60 * 60 * 1_000;
const INSTANCE_ID_KEY = "instance_id";

const number = (value: unknown) => Number(value ?? 0);

function activity(row: Record<string, unknown>, suffix: "12h" | "7d"): Activity {
  return {
    gatewayRequests: number(row[`gateway_${suffix}`]),
    tenantRequests: number(row[`tenant_${suffix}`]),
    endUserRequests: number(row[`end_user_${suffix}`]),
    mcpRequests: number(row[`mcp_${suffix}`]),
    chatTurns: number(row[`chat_${suffix}`]),
    embedChatTurns: number(row[`embed_chat_${suffix}`]),
    tenants: number(row[`tenants_${suffix}`]),
  };
}

export const telemetryStore: TelemetryStore = {
  async instanceId() {
    // Two replicas starting together must agree: the first insert wins.
    await db.execute(sql`
      INSERT INTO instance_state (key, value) VALUES (${INSTANCE_ID_KEY}, ${randomUUID()})
      ON CONFLICT (key) DO NOTHING
    `);
    const result = await db.execute(
      sql`SELECT value FROM instance_state WHERE key = ${INSTANCE_ID_KEY}`,
    );
    return String(result.rows[0]?.value);
  },

  async counts(now: Date): Promise<InstanceCounts> {
    const since12h = new Date(now.getTime() - 12 * HOUR_MS);
    const since7d = new Date(now.getTime() - 7 * 24 * HOUR_MS);
    const totals = await db.execute(sql`
      SELECT
        (SELECT count(*) FROM organization) AS organizations,
        (SELECT count(*) FROM "user") AS users,
        (SELECT count(*) FROM project) AS projects,
        (SELECT count(DISTINCT project_id) FROM clickhouse_connection) AS connected_projects,
        (SELECT count(*) FROM project WHERE current_revision IS NOT NULL) AS published_projects
    `);
    const gateway = await db.execute(sql`
      SELECT
        count(*) AS gateway_7d,
        count(*) FILTER (WHERE started_at >= ${since12h}) AS gateway_12h,
        count(*) FILTER (WHERE tenant_id IS NOT NULL) AS tenant_7d,
        count(*) FILTER (WHERE tenant_id IS NOT NULL AND started_at >= ${since12h}) AS tenant_12h,
        count(*) FILTER (WHERE end_user_subject_hash IS NOT NULL) AS end_user_7d,
        count(*) FILTER (WHERE end_user_subject_hash IS NOT NULL AND started_at >= ${since12h}) AS end_user_12h,
        count(*) FILTER (WHERE transport = 'mcp') AS mcp_7d,
        count(*) FILTER (WHERE transport = 'mcp' AND started_at >= ${since12h}) AS mcp_12h,
        count(DISTINCT (project_id, tenant_id)) FILTER (WHERE tenant_id IS NOT NULL) AS tenants_7d,
        count(DISTINCT (project_id, tenant_id))
          FILTER (WHERE tenant_id IS NOT NULL AND started_at >= ${since12h}) AS tenants_12h
      FROM gateway_request_log
      WHERE started_at >= ${since7d}
    `);
    const chat = await db.execute(sql`
      SELECT
        count(*) AS chat_7d,
        count(*) FILTER (WHERE started_at >= ${since12h}) AS chat_12h,
        count(*) FILTER (WHERE surface = 'embed') AS embed_chat_7d,
        count(*) FILTER (WHERE surface = 'embed' AND started_at >= ${since12h}) AS embed_chat_12h
      FROM assistant_request_log
      WHERE started_at >= ${since7d}
    `);
    const total = totals.rows[0] ?? {};
    const row = { ...gateway.rows[0], ...chat.rows[0] };
    return {
      totals: {
        organizations: number(total.organizations),
        users: number(total.users),
        projects: number(total.projects),
        connectedProjects: number(total.connected_projects),
        publishedProjects: number(total.published_projects),
      },
      last12h: activity(row, "12h"),
      last7d: activity(row, "7d"),
    };
  },
};

/** The instance's configuration as switches and enums; never a value from it. */
export function instanceSettings(environment: Environment): InstanceSettings {
  const methods = signInMethods(parseServerEnvironment(environment).signIn);
  return {
    assistant: !environment.ANTHROPIC_API_KEY?.trim()
      ? "none"
      : environment.ANTHROPIC_BASE_URL?.trim()
        ? "gateway"
        : "anthropic-api",
    // A generic OIDC provider is reported as `oidc`, never by the name the operator gave it.
    signIn: [...(methods.password ? ["password"] : []), ...methods.providers.map(({ id }) => id)],
    mail: mailProvider(environment) ?? "none",
    privateClickHouse: Boolean(
      environment[CLICKHOUSE_ALLOWED_HOSTS]?.trim() ||
      environment[CLICKHOUSE_ALLOWED_IP_RANGES]?.trim(),
    ),
  };
}
