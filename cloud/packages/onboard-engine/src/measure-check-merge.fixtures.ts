import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import type { DiscoveredSchema, DiscoveredTable } from "./introspection";

/** A daily-active-users view over events, as discovery parses it. */
const column = (name: string, type: string) => ({ name, type, supported: true, comment: "" });
export const view: DiscoveredTable = {
  name: "daily_active_users_mv",
  supported: true,
  comment: "",
  engine: "MaterializedView",
  engineMetadata: { family: "MaterializedView", target: "daily_active_users", source: "events" },
  columns: [],
  viewDefinition: {
    source: "events",
    groups: [{ column: "day", sourceColumn: "event_time", bucket: "toDate" }],
    states: [{ column: "users", fn: "uniq", argument: "user_id" }],
    where: [{ column: "kind", operator: "!=", literal: "'test'" }],
  },
};
export const mergeSchema = (views: readonly DiscoveredTable[] = [view]): DiscoveredSchema => ({
  database: "hq_saas",
  truncated: false,
  tables: [
    {
      name: "daily_active_users",
      supported: true,
      comment: "",
      engine: "AggregatingMergeTree",
      sortingKey: "day",
      columns: [column("day", "Date"), column("users", "AggregateFunction(uniq, Nullable(UUID))")],
    },
    {
      name: "events",
      supported: true,
      comment: "",
      engine: "MergeTree",
      columns: [
        column("user_id", "Nullable(UUID)"),
        column("event_time", "DateTime"),
        column("kind", "String"),
      ],
    },
    ...views,
  ],
});
export const mergeModel = (aggregation = "merge") =>
  ({
    kind: "hypequery-deployment",
    version: 2,
    datasets: [
      {
        name: "daily_active_users",
        source: "daily_active_users",
        tenant: { kind: "not-required" },
        dimensions: [],
        filters: [],
        measures: [
          {
            name: "active_users",
            aggregation,
            ...(aggregation === "merge" ? { stateFunction: "uniq" } : {}),
            field: "users",
            filters: [],
          },
        ],
        relationships: [],
      },
    ],
  }) as unknown as ProtocolDeploymentContract;
